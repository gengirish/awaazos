import { NextResponse } from "next/server";

import { demoStoreResponse } from "@/lib/demo-guard";
import { orderHoldsStock, PENDING_HOLD_MINUTES } from "@/lib/drops";
import { prisma } from "@/lib/prisma";
import { getClientIp, makeLimiter, tooManyRequests } from "@/lib/ratelimit";
import { classifyRazorpayRefusal, clearRazorpayIssue, recordRazorpayIssue } from "@/lib/razorpay-issue";
import { findStorefrontOrderForPayment, onlineGateway } from "@/lib/online-payment";
import {
  checkoutKey,
  createRazorpayOrder,
  fetchRazorpayOrder,
  getVendorRazorpayCreds,
  RazorpayApiError,
  type RazorpayCreds,
} from "@/lib/storefront-razorpay";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Buyer starts an online payment for a storefront order.
 *
 * Public, keyed on the 192-bit order token + the storefront gate. Creates (or
 * reuses) a Razorpay Order on the VENDOR's own account for exactly the order's
 * `totalPaise` — the amount is never taken from the client. Returns only the
 * public key id; secrets never leave the server.
 *
 * Eligible only while the order is an unpaid UPI order still holding its stock,
 * and no UTR has been submitted (that would risk a double payment).
 */

const startPaymentRateLimit = makeLimiter({
  name: "storefront-rzp-order",
  windowMs: 60_000,
  max: 20,
});

const TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;

function err(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

async function reusableOrderId(
  creds: RazorpayCreds,
  orderId: string,
  amountPaise: number,
): Promise<{ id: string } | { paid: true } | null> {
  try {
    const o = await fetchRazorpayOrder(creds, orderId);
    if (o.status === "paid") return { paid: true };
    if (o.amount === amountPaise && o.currency === "INR") return { id: o.id };
    return null;
  } catch {
    // Unknown to these keys (e.g. vendor switched test → live) or transient:
    // a fresh order is always safe — the old one was never paid through us.
    return null;
  }
}

export async function POST(req: Request, props: { params: Promise<{ slug: string; token: string }> }) {
  const params = await props.params;
  try {
    const rl = await startPaymentRateLimit.check(getClientIp(req));
    if (!rl.ok) return tooManyRequests(rl, "storefront-rzp-order");
    if (!TOKEN_RE.test(params.token)) return err("Not found", 404);

    const order = await findStorefrontOrderForPayment(params.slug, params.token);
    if (!order) return err("Not found", 404);
    // A demo store never takes a payment (lib/demo-guard.ts): no Razorpay call, no write.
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

    // Same gate as the order page: effective plan (expiry, lib/plan.ts) + saved creds,
    // and Razorpay is this store's gateway (a Cashfree store pays through …/cashfree).
    if (onlineGateway(order.vendor, order.vendor.settings, now) !== "razorpay") {
      return err("online_payment_unavailable", 409);
    }
    const creds = await getVendorRazorpayCreds(order.vendorId);
    if (!creds) return err("online_payment_unavailable", 409);

    let razorpayOrderId: string | null = null;
    if (order.razorpayOrderId) {
      const reuse = await reusableOrderId(creds, order.razorpayOrderId, order.totalPaise);
      // Razorpay already captured it; the webhook / verify call will flip our row.
      if (reuse && "paid" in reuse) return err("payment_processing", 409);
      if (reuse) razorpayOrderId = reuse.id;
    }

    if (!razorpayOrderId) {
      let created;
      try {
        created = await createRazorpayOrder({
          creds,
          amountPaise: order.totalPaise,
          receipt: order.billNumber,
          notes: { transactionId: order.id, vendorId: order.vendorId },
        });
      } catch (e) {
        const status = (e as { status?: unknown } | null)?.status;
        const issue = e instanceof RazorpayApiError && typeof status === "number" ? classifyRazorpayRefusal(status) : null;
        console.warn(
          JSON.stringify({
            event: "storefront_rzp_order_create_failed",
            vendorId: order.vendorId,
            method: creds.kind,
            error: e instanceof Error ? e.name : "unknown",
            status: status ?? null,
            issue,
          }),
        );
        if (issue) {
          // The seller's account refused (not activated, access revoked): tell the
          // seller in Settings, and send this buyer to UPI rather than "try again".
          await recordRazorpayIssue(order.vendorId, issue);
          return err("online_payment_unavailable", 409);
        }
        return err("razorpay_unavailable", 502);
      }
      await clearRazorpayIssue(order.vendorId);

      // Compare-and-set on the id we started from: two taps racing must not
      // leave the buyer paying an order id we no longer have on file.
      const res = await prisma.transaction.updateMany({
        where: {
          id: order.id,
          vendorId: order.vendorId,
          paymentStatus: "PENDING",
          razorpayOrderId: order.razorpayOrderId,
        },
        data: { razorpayOrderId: created.id },
      });
      if (res.count === 1) {
        razorpayOrderId = created.id;
      } else {
        const current = await prisma.transaction.findFirst({
          where: { id: order.id, vendorId: order.vendorId },
          select: { razorpayOrderId: true, paymentStatus: true },
        });
        if (!current || current.paymentStatus !== "PENDING" || !current.razorpayOrderId) {
          return err("not_awaiting_payment", 409);
        }
        razorpayOrderId = current.razorpayOrderId;
      }
    }

    return NextResponse.json({
      data: {
        keyId: checkoutKey(creds), // public by design — Checkout needs it in the browser
        razorpayOrderId,
        amountPaise: order.totalPaise,
        currency: "INR",
        name: order.vendor.name,
        billNumber: order.billNumber,
        // Checkout closes when the hold ends. A confirmed order keeps its stock: no deadline.
        holdSecondsLeft:
          order.fulfilmentStatus === "PLACED"
            ? Math.ceil((order.createdAt.getTime() + PENDING_HOLD_MINUTES * 60_000 - now.getTime()) / 1000)
            : null,
      },
    });
  } catch (e) {
    console.error(
      JSON.stringify({
        event: "storefront_rzp_order_failed",
        slug: params.slug,
        error: e instanceof Error ? e.name : "unknown",
        code: (e as { code?: unknown } | null)?.code ?? null,
      }),
    );
    return err("Internal server error", 500);
  }
}
