import { NextResponse } from "next/server";

import { demoStoreResponse } from "@/lib/demo-guard";
import { findStorefrontOrderForPayment } from "@/lib/online-payment";
import { prisma } from "@/lib/prisma";
import { getClientIp, makeLimiter, tooManyRequests } from "@/lib/ratelimit";
import { confirmCashfreePayment, getVendorCashfreeCreds } from "@/lib/storefront-cashfree";
import { alertSellerOnlinePaid } from "@/lib/storefront-online-paid";
import { applyOnlineCapture } from "@/lib/storefront-payment-issue";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The buyer's browser says Cashfree's checkout finished. Nothing it sends is
 * trusted (there is no body): the Cashfree order on file is fetched as the vendor
 * and must be PAID for the order's own amount, in INR. Then `applyOnlineCapture`,
 * the same path as the webhook (idempotent; credits DailySummary once, flags a
 * payment that landed where it shouldn't). The webhook
 * (app/api/webhooks/cashfree-partner) does the same independently, so a buyer
 * closing the tab still gets paid.
 */

const verifyRateLimit = makeLimiter({ name: "storefront-cf-verify", windowMs: 60_000, max: 20 });

const TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;

function err(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

export async function POST(req: Request, props: { params: Promise<{ slug: string; token: string }> }) {
  const params = await props.params;
  try {
    const rl = await verifyRateLimit.check(getClientIp(req));
    if (!rl.ok) return tooManyRequests(rl, "storefront-cf-verify");
    if (!TOKEN_RE.test(params.token)) return err("Not found", 404);

    const order = await findStorefrontOrderForPayment(params.slug, params.token);
    if (!order) return err("Not found", 404);
    // A demo store never takes a payment (lib/demo-guard.ts): no Cashfree call, no write.
    if (order.vendor.isDemo) return demoStoreResponse();
    if (!order.cashfreeOrderId) return err("order_mismatch", 400);

    const creds = await getVendorCashfreeCreds(order.vendorId);
    if (!creds) return err("online_payment_unavailable", 409);

    let confirmed;
    try {
      confirmed = await confirmCashfreePayment(creds, order.cashfreeOrderId, order.totalPaise);
    } catch {
      return err("cashfree_unavailable", 502);
    }
    if (!confirmed.paid) return err("not_paid_yet", 409);

    const { marked, issue } = await applyOnlineCapture({
      vendorId: order.vendorId,
      transactionId: order.id,
      capture: { gateway: "cashfree", cashfreeOrderId: order.cashfreeOrderId, cashfreePaymentId: confirmed.cfPaymentId },
    });
    if (marked) {
      // A flagged payment has already sent its own alert: one push per payment.
      if (!issue) await alertSellerOnlinePaid(order.vendorId, order.id);
      console.info(
        JSON.stringify({ event: "storefront_cf_paid", via: "checkout", vendorId: order.vendorId, transactionId: order.id }),
      );
      return NextResponse.json({ data: { paid: true } });
    }

    // Lost a race with the webhook (fine), or the order was cancelled while the
    // buyer was paying: applyOnlineCapture has put that on the seller's board.
    const current = await prisma.transaction.findFirst({
      where: { id: order.id, vendorId: order.vendorId },
      select: { paymentStatus: true },
    });
    if (current?.paymentStatus === "PAID") return NextResponse.json({ data: { paid: true } });
    console.warn(
      JSON.stringify({ event: "storefront_cf_paid_unapplied", via: "checkout", vendorId: order.vendorId, transactionId: order.id }),
    );
    return err("not_awaiting_payment", 409);
  } catch (e) {
    console.error(
      JSON.stringify({
        event: "storefront_cf_verify_failed",
        slug: params.slug,
        error: e instanceof Error ? e.name : "unknown",
        code: (e as { code?: unknown } | null)?.code ?? null,
      }),
    );
    return err("Internal server error", 500);
  }
}
