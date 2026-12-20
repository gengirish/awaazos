import { NextResponse } from "next/server";

import { demoStoreResponse } from "@/lib/demo-guard";
import { orderHoldsStock } from "@/lib/drops";
import { findStorefrontOrderForPayment, onlineGateway } from "@/lib/online-payment";
import { prisma } from "@/lib/prisma";
import { getClientIp, makeLimiter, tooManyRequests } from "@/lib/ratelimit";
import { clearRazorpayIssue, recordRazorpayIssue } from "@/lib/razorpay-issue";
import {
  type CashfreeCreds,
  cashfreeCustomerId,
  cashfreeCustomerPhone,
  classifyCashfreeRefusal,
  createCashfreeOrder,
  fetchCashfreeOrder,
  getVendorCashfreeCreds,
  newCashfreeOrderId,
} from "@/lib/storefront-cashfree";
import { appBaseUrl } from "@/lib/storefront-razorpay";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Buyer starts an online payment for a storefront order on a Connect Cashfree
 * store. The twin of ../razorpay/route.ts: public, keyed on the 192-bit order token
 * + the storefront gate, eligible only while the order is an unpaid UPI order still
 * holding its stock with no claim or UTR.
 *
 * Creates (or reuses) a Cashfree order on the VENDOR's own account for exactly the
 * order's `totalPaise`, never an amount from the client, and returns only the
 * `payment_session_id` the Cashfree checkout needs. Cashfree requires the buyer's
 * phone: it goes to Cashfree as a 10-digit number and nowhere else (never a log).
 */

const startPaymentRateLimit = makeLimiter({ name: "storefront-cf-order", windowMs: 60_000, max: 20 });

const TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;

function err(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

/** The Cashfree order on file, if it can still be paid for this amount. */
async function reusableSession(
  creds: CashfreeCreds,
  orderId: string,
  amountPaise: number,
): Promise<{ paymentSessionId: string } | { paid: true } | null> {
  try {
    const o = await fetchCashfreeOrder(creds, orderId);
    if (o.status === "PAID") return { paid: true };
    if (o.status === "ACTIVE" && o.amountPaise === amountPaise && o.currency === "INR" && o.paymentSessionId) {
      return { paymentSessionId: o.paymentSessionId };
    }
    return null;
  } catch {
    // Unknown to this link (reconnected, sandbox → production) or transient: a fresh
    // order is always safe — the old one was never paid through us.
    return null;
  }
}

export async function POST(req: Request, props: { params: Promise<{ slug: string; token: string }> }) {
  const params = await props.params;
  try {
    const rl = await startPaymentRateLimit.check(getClientIp(req));
    if (!rl.ok) return tooManyRequests(rl, "storefront-cf-order");
    if (!TOKEN_RE.test(params.token)) return err("Not found", 404);

    const order = await findStorefrontOrderForPayment(params.slug, params.token);
    if (!order) return err("Not found", 404);
    // A demo store never takes a payment (lib/demo-guard.ts): no Cashfree call, no write.
    if (order.vendor.isDemo) return demoStoreResponse();

    const now = new Date();
    if (
      order.paymentMethod !== "UPI" ||
      order.paymentStatus !== "PENDING" ||
      order.fulfilmentStatus === "CANCELLED" ||
      order.upiRef ||
      order.paymentClaimedAt
    ) {
      return err("not_awaiting_payment", 409);
    }
    if (!orderHoldsStock(order, now)) return err("order_expired", 409);
    if (onlineGateway(order.vendor, order.vendor.settings, now) !== "cashfree") {
      return err("online_payment_unavailable", 409);
    }
    const creds = await getVendorCashfreeCreds(order.vendorId, now);
    if (!creds) return err("online_payment_unavailable", 409);

    let cashfreeOrderId: string | null = null;
    let paymentSessionId: string | null = null;
    if (order.cashfreeOrderId) {
      const reuse = await reusableSession(creds, order.cashfreeOrderId, order.totalPaise);
      // Cashfree already has the money; the webhook / verify call will flip our row.
      if (reuse && "paid" in reuse) return err("payment_processing", 409);
      if (reuse) {
        cashfreeOrderId = order.cashfreeOrderId;
        paymentSessionId = reuse.paymentSessionId;
      }
    }

    if (!cashfreeOrderId) {
      // Read only here, for Cashfree's required field: never logged, never returned.
      const contact = await prisma.transaction.findFirst({
        where: { id: order.id, vendorId: order.vendorId },
        select: { customerPhone: true },
      });
      const phone = cashfreeCustomerPhone(contact?.customerPhone);
      if (!phone) return err("online_payment_unavailable", 409);

      const newId = newCashfreeOrderId();
      let created;
      try {
        created = await createCashfreeOrder({
          creds,
          orderId: newId,
          amountPaise: order.totalPaise,
          customerId: cashfreeCustomerId(order.id),
          customerPhone: phone,
          // Where Cashfree sends a buyer whose checkout couldn't open as a window.
          returnUrl: `${appBaseUrl()}/s/${encodeURIComponent(params.slug)}/o/${encodeURIComponent(params.token)}`,
          note: `Order ${order.billNumber}`,
          transactionId: order.id,
        });
      } catch (e) {
        const issue = classifyCashfreeRefusal(e);
        console.warn(
          JSON.stringify({
            event: "storefront_cf_order_create_failed",
            vendorId: order.vendorId,
            error: e instanceof Error ? e.name : "unknown",
            status: (e as { status?: unknown } | null)?.status ?? null,
            code: (e as { code?: unknown } | null)?.code ?? null,
            issue,
          }),
        );
        if (issue) {
          // The seller's account refused (not activated, link revoked): tell the seller
          // in Settings, and send this buyer to UPI rather than "try again".
          await recordRazorpayIssue(order.vendorId, issue, now, "cashfree");
          return err("online_payment_unavailable", 409);
        }
        return err("cashfree_unavailable", 502);
      }
      await clearRazorpayIssue(order.vendorId);

      // Compare-and-set on the id we started from: two taps racing must not leave
      // the buyer paying an order id we no longer have on file.
      const res = await prisma.transaction.updateMany({
        where: { id: order.id, vendorId: order.vendorId, paymentStatus: "PENDING", cashfreeOrderId: order.cashfreeOrderId },
        data: { cashfreeOrderId: created.orderId },
      });
      if (res.count === 1) {
        cashfreeOrderId = created.orderId;
        paymentSessionId = created.paymentSessionId;
      } else {
        const current = await prisma.transaction.findFirst({
          where: { id: order.id, vendorId: order.vendorId },
          select: { cashfreeOrderId: true, paymentStatus: true },
        });
        if (!current || current.paymentStatus !== "PENDING" || !current.cashfreeOrderId) {
          return err("not_awaiting_payment", 409);
        }
        const reuse = await reusableSession(creds, current.cashfreeOrderId, order.totalPaise);
        if (!reuse || "paid" in reuse) return err("payment_processing", 409);
        cashfreeOrderId = current.cashfreeOrderId;
        paymentSessionId = reuse.paymentSessionId;
      }
    }

    return NextResponse.json({
      data: {
        paymentSessionId,
        // The checkout script runs in the mode the store's link was made in.
        mode: creds.mode,
        billNumber: order.billNumber,
        amountPaise: order.totalPaise,
      },
    });
  } catch (e) {
    console.error(
      JSON.stringify({
        event: "storefront_cf_order_failed",
        slug: params.slug,
        error: e instanceof Error ? e.name : "unknown",
        code: (e as { code?: unknown } | null)?.code ?? null,
      }),
    );
    return err("Internal server error", 500);
  }
}
