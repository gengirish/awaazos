/**
 * What a storefront Razorpay webhook does AFTER its signature checked out. Shared
 * by the per-vendor route (`/api/webhooks/razorpay-orders/[vendorId]`, pasted-keys
 * stores) and the partner route (`/api/webhooks/razorpay-partner`, "Connect
 * Razorpay" stores) so the paid-marking rules can't drift apart.
 *
 * Returns "ack" for anything handled, irrelevant or unmatched (Razorpay must stop
 * retrying) and "retry" only for our own failures. Never logs the body or any
 * customer field.
 *
 * `refund.processed` (`applyRazorpayRefundEvent`): a refund the seller made on the
 * Razorpay dashboard for an order they cancelled with "I'll refund it myself"
 * (`refundLeftToSeller`) is recorded on it, so it reads "Refunded" instead of "Refund
 * from Razorpay". Only a refund that covers the whole order, only onto an order with
 * no refund of ours yet. A refund of an order that is still live changes nothing: the
 * seller cancels it on the board, and that cancel finds the refund instead of paying again.
 * Only pasted-keys stores receive this event: Razorpay doesn't offer refund events on a
 * partner app's webhook, so Connect stores never send it (the Refund button covers them).
 */

import { bumpOrderSignal } from "@/lib/drops-signal";
import { prisma } from "@/lib/prisma";
import { alertSellerOnlinePaid } from "@/lib/storefront-online-paid";
import { applyRazorpayCapture } from "@/lib/storefront-payment-issue";

const PAYMENT_EVENTS = new Set(["payment.captured", "order.paid"]);
const REFUND_EVENT = "refund.processed";

type Json = Record<string, unknown>;

export function obj(v: unknown): Json | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
}
export function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}
function int(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) ? v : null;
}

/** Parse a verified body; null for non-JSON or non-object. */
export function parseWebhookBody(rawBody: string): Json | null {
  try {
    return obj(JSON.parse(rawBody));
  } catch {
    return null;
  }
}

/**
 * Which orders this delivery may touch: one vendor (path-scoped secret), or the
 * Razorpay account named in the body (platform-wide partner secret).
 */
export type PaymentEventScope = { kind: "vendor"; vendorId: string } | { kind: "account"; accountId: string };

export async function applyRazorpayPaymentEvent(
  body: Json,
  scope: PaymentEventScope,
  via: "webhook" | "partner_webhook",
): Promise<"ack" | "retry"> {
  const event = str(body.event) ?? "";
  if (event === REFUND_EVENT) return applyRazorpayRefundEvent(body, scope, via);
  if (!PAYMENT_EVENTS.has(event)) return "ack";

  const payload = obj(body.payload);
  const payment = obj(obj(payload?.payment)?.entity);
  const rzOrder = obj(obj(payload?.order)?.entity);

  const razorpayOrderId = str(payment?.order_id) ?? str(rzOrder?.id);
  const razorpayPaymentId = str(payment?.id);
  if (!razorpayOrderId) return "ack";

  // Amount actually paid, in paise.
  const amountPaid = int(payment?.amount) ?? int(rzOrder?.amount_paid);
  const currency = str(payment?.currency) ?? str(rzOrder?.currency) ?? "INR";
  // Our notes live on the order; payment notes only carry Checkout's own.
  const notesTxnId = str(obj(rzOrder?.notes)?.transactionId) ?? str(obj(payment?.notes)?.transactionId);

  const logScope = scope.kind === "vendor" ? { vendorId: scope.vendorId } : {};

  try {
    const txn = await prisma.transaction.findFirst({
      where:
        scope.kind === "vendor"
          ? { razorpayOrderId, vendorId: scope.vendorId, source: "STOREFRONT" }
          : {
              razorpayOrderId,
              source: "STOREFRONT",
              vendor: { settings: { is: { razorpayAccountId: scope.accountId } } },
            },
      select: { id: true, vendorId: true, totalPaise: true },
    });
    if (!txn) {
      console.warn(JSON.stringify({ event: "webhook_rzp_orders_unmatched", via, ...logScope, rzEvent: event }));
      return "ack";
    }
    if (
      (notesTxnId && notesTxnId !== txn.id) ||
      amountPaid === null ||
      amountPaid !== txn.totalPaise ||
      currency !== "INR"
    ) {
      console.warn(
        JSON.stringify({
          event: "webhook_rzp_orders_mismatch",
          via,
          vendorId: txn.vendorId,
          transactionId: txn.id,
          rzEvent: event,
          notesMatch: !notesTxnId || notesTxnId === txn.id,
          amountMatch: amountPaid === txn.totalPaise,
          currencyMatch: currency === "INR",
        }),
      );
      return "ack";
    }

    const { marked, issue } = await applyRazorpayCapture({
      vendorId: txn.vendorId,
      transactionId: txn.id,
      razorpayOrderId,
      razorpayPaymentId,
    });
    console.info(
      JSON.stringify({
        event: marked ? "storefront_rzp_paid" : "storefront_rzp_paid_unapplied",
        via,
        rzEvent: event,
        vendorId: txn.vendorId,
        transactionId: txn.id,
      }),
    );
    // A flagged payment has already sent its own alert: one push per payment.
    if (marked && !issue) await alertSellerOnlinePaid(txn.vendorId, txn.id);
    return "ack";
  } catch (e) {
    console.error(
      JSON.stringify({
        event: "webhook_rzp_orders_failed",
        via,
        ...logScope,
        error: e instanceof Error ? e.name : "unknown",
        code: (e as { code?: unknown } | null)?.code ?? null,
      }),
    );
    return "retry";
  }
}

/** `refund.processed`: see the header. */
export async function applyRazorpayRefundEvent(
  body: Json,
  scope: PaymentEventScope,
  via: "webhook" | "partner_webhook",
): Promise<"ack" | "retry"> {
  const payload = obj(body.payload);
  const refund = obj(obj(payload?.refund)?.entity);
  const payment = obj(obj(payload?.payment)?.entity);

  const refundId = str(refund?.id);
  const razorpayPaymentId = str(refund?.payment_id) ?? str(payment?.id);
  if (!refundId || !/^rfnd_[A-Za-z0-9]{6,40}$/.test(refundId) || !razorpayPaymentId) return "ack";
  if (str(refund?.status) !== "processed") return "ack";
  // Everything refunded on this payment so far; the one refund's amount when the payment isn't sent.
  const refundedPaise = int(payment?.amount_refunded) ?? int(refund?.amount);
  const currency = str(refund?.currency) ?? "INR";

  const logScope = scope.kind === "vendor" ? { vendorId: scope.vendorId } : {};
  try {
    const txn = await prisma.transaction.findFirst({
      where:
        scope.kind === "vendor"
          ? { razorpayPaymentId, vendorId: scope.vendorId, source: "STOREFRONT" }
          : {
              razorpayPaymentId,
              source: "STOREFRONT",
              vendor: { settings: { is: { razorpayAccountId: scope.accountId } } },
            },
      select: { id: true, vendorId: true, totalPaise: true, fulfilmentStatus: true, paymentStatus: true, razorpayRefundId: true },
    });
    if (!txn) {
      console.warn(JSON.stringify({ event: "webhook_rzp_refund_unmatched", via, ...logScope }));
      return "ack";
    }
    const owed = txn.fulfilmentStatus === "CANCELLED" && txn.paymentStatus === "REFUNDED" && txn.razorpayRefundId === null;
    const whole = refundedPaise !== null && refundedPaise >= txn.totalPaise && currency === "INR";
    if (!owed || !whole) {
      console.info(
        JSON.stringify({
          event: "storefront_rzp_refund_not_recorded",
          via,
          vendorId: txn.vendorId,
          transactionId: txn.id,
          owed,
          whole,
        }),
      );
      return "ack";
    }
    const r = await prisma.transaction.updateMany({
      where: {
        id: txn.id,
        vendorId: txn.vendorId,
        source: "STOREFRONT",
        razorpayPaymentId,
        fulfilmentStatus: "CANCELLED",
        paymentStatus: "REFUNDED",
        razorpayRefundId: null,
      },
      data: { razorpayRefundId: refundId },
    });
    console.info(
      JSON.stringify({
        event: r.count === 1 ? "storefront_rzp_refund_recorded" : "storefront_rzp_refund_already_recorded",
        via,
        vendorId: txn.vendorId,
        transactionId: txn.id,
      }),
    );
    // Awaited: the function may stop once the webhook answers. It never throws.
    if (r.count === 1) await bumpOrderSignal(txn.vendorId);
    return "ack";
  } catch (e) {
    console.error(
      JSON.stringify({
        event: "webhook_rzp_refund_failed",
        via,
        ...logScope,
        error: e instanceof Error ? e.name : "unknown",
        code: (e as { code?: unknown } | null)?.code ?? null,
      }),
    );
    return "retry";
  }
}
