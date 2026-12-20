/**
 * When an online payment (the store's own Razorpay or Cashfree) lands somewhere it
 * shouldn't: on a cancelled order, on an already paid order, or late enough to
 * oversell a drop. Pure and client-safe; the database side is
 * lib/storefront-payment-issue.ts.
 *
 * The gateway has the buyer's money in all three, so none is only a log line: the
 * order carries the issue on the seller's board until they answer it. Refunding is
 * the store's own gateway refund (lib/storefront-order-refund.ts), MANAGER and up.
 *
 * `paymentIssuePaymentId` survives the answer on purpose: Razorpay sends one payment
 * as `payment.captured` and `order.paid` and retries both (Cashfree retries too), so a
 * repeat of an answered payment must not raise the issue again.
 *
 * Payment keys: a Razorpay payment is its `pay_…` id. A Cashfree order takes one
 * successful payment, so its key is our order id (`cashfreePaymentKey`): stable
 * whether the verify call or the webhook saw it first, and with or without
 * Cashfree's `cf_payment_id`.
 */

import type { FulfilmentStatus, PaymentStatus } from "@prisma/client";

import { type OnlineGateway, onlineGatewayName } from "@/lib/online-gateway";

export const PAYMENT_ISSUES = ["paid_after_cancel", "paid_late_oversold", "paid_twice"] as const;
export type PaymentIssue = (typeof PAYMENT_ISSUES)[number];

export function parsePaymentIssue(value: string | null | undefined): PaymentIssue | null {
  return PAYMENT_ISSUES.find((i) => i === value) ?? null;
}

/** The online payment fields of an order (Cashfree's optional: older callers only know Razorpay). */
export type OnlinePaymentFields = {
  razorpayPaymentId: string | null;
  razorpayRefundId: string | null;
  cashfreeOrderId?: string | null;
  cashfreePaymentId?: string | null;
  cashfreeRefundId?: string | null;
};

/** The key a Cashfree payment is known by (see the header): one per Cashfree order. */
export function cashfreePaymentKey(cashfreeOrderId: string): string {
  return `cf_${cashfreeOrderId}`;
}

/** The gateway a payment key (`paymentIssuePaymentId`) belongs to. */
export function gatewayOfPaymentKey(key: string | null | undefined): OnlineGateway | null {
  if (!key) return null;
  return key.startsWith("cf_") ? "cashfree" : "razorpay";
}

/** Which gateway took this order's online payment; null when none did (UPI, cash, a seller's tap). */
export function paidOnlineVia(t: Pick<OnlinePaymentFields, "razorpayPaymentId" | "cashfreePaymentId">): OnlineGateway | null {
  if (t.razorpayPaymentId) return "razorpay";
  if (t.cashfreePaymentId) return "cashfree";
  return null;
}

/** The order's online payment as a payment key (see the header), or null. */
export function onlinePaymentKey(
  t: Pick<OnlinePaymentFields, "razorpayPaymentId" | "cashfreeOrderId" | "cashfreePaymentId">,
): string | null {
  if (t.razorpayPaymentId) return t.razorpayPaymentId;
  if (t.cashfreePaymentId && t.cashfreeOrderId) return cashfreePaymentKey(t.cashfreeOrderId);
  return null;
}

/** The refund we sent through the order's gateway, if any. */
export function onlineRefundId(t: OnlinePaymentFields): string | null {
  return paidOnlineVia(t) === "cashfree" ? (t.cashfreeRefundId ?? null) : t.razorpayRefundId;
}

/** "Refund from Razorpay" / "Refund from Cashfree": what a screen says for `refundLeftToSeller`. */
export function refundFromLabel(gateway: OnlineGateway | null | undefined): string {
  return `Refund from ${onlineGatewayName(gateway)}`;
}

export const REFUND_FROM_RAZORPAY_LABEL = refundFromLabel("razorpay");

/**
 * A cancelled order a gateway paid that we never refunded: the seller chose "Cancel
 * anyway, I'll refund it myself", or it was cancelled before refunds existed.
 * Cancel still stores REFUNDED (lib/drops.ts `cancelOrder`), but no money moved
 * through us, so no screen may say "Refunded": it says `refundFromLabel`.
 * The gateway's refund id (`razorpayRefundId` / `cashfreeRefundId`) proves a refund we sent.
 */
export function refundLeftToSeller(t: OnlinePaymentFields & { paymentStatus: PaymentStatus }): boolean {
  return t.paymentStatus === "REFUNDED" && paidOnlineVia(t) !== null && onlineRefundId(t) === null;
}

/** The flagged payment is money to give back. A late order is kept or cancelled instead. */
export function issueOffersRefund(issue: PaymentIssue | null | undefined): boolean {
  return issue === "paid_after_cancel" || issue === "paid_twice";
}

/** The issue a captured payment raises when `markOrderPaid` didn't apply it; null = nothing wrong. */
export function issueForUnappliedCapture(
  o: Pick<OnlinePaymentFields, "razorpayPaymentId" | "cashfreeOrderId" | "cashfreePaymentId"> & {
    fulfilmentStatus: FulfilmentStatus | null;
    paymentStatus: PaymentStatus;
    paymentIssuePaymentId: string | null;
  },
  paymentKey: string | null,
): PaymentIssue | null {
  // With no payment key there is nothing to tell apart or to refund.
  if (!paymentKey) return null;
  // The same payment again: `order.paid` after `payment.captured`, a retry, verify.
  if (paymentKey === onlinePaymentKey(o) || paymentKey === o.paymentIssuePaymentId) return null;
  if (o.fulfilmentStatus === "CANCELLED") return "paid_after_cancel";
  return o.paymentStatus === "PAID" ? "paid_twice" : null;
}

/**
 * What a refund costs the seller. "Razorpay keeps its fee" is from its refund docs: the
 * fee charged at capture is not reversed. Cashfree's docs say nothing on this, so its
 * copy only says it may.
 */
export function refundTerms(gateway: OnlineGateway | null | undefined = "razorpay"): string {
  const name = onlineGatewayName(gateway);
  return gateway === "cashfree"
    ? `The money goes back from your ${name} balance, usually within a week. ${name} may keep its fee on the original payment.`
    : `The money goes back from your ${name} balance, usually within a week. ${name} keeps its fee on the original payment.`;
}

export const REFUND_TERMS = refundTerms("razorpay");

export const REFUND_MANAGER_ONLY = "Ask a manager or the owner to do this: it sends money back to the customer.";

export function paymentIssueCopy(
  issue: PaymentIssue,
  amountLabel: string,
  gateway: OnlineGateway | null | undefined = "razorpay",
): { title: string; body: string; keepLabel: string; pushBody: string } {
  const name = onlineGatewayName(gateway);
  switch (issue) {
    case "paid_after_cancel":
      return {
        title: "Paid after you cancelled",
        body: `The customer paid ${amountLabel} online after this order was cancelled. ${name} has the money, so refund it or make the order.`,
        keepLabel: `I'll refund from ${name}`,
        pushBody: `paid after it was cancelled. Refund it from the orders board`,
      };
    case "paid_late_oversold":
      return {
        title: "Paid late, and you're oversold",
        body: `The customer paid ${amountLabel} after their hold ran out, and these items had sold out by then. Make extra, or cancel and refund.`,
        keepLabel: "Keep order, I'll make extra",
        pushBody: `paid late and you're oversold. Keep it or refund it`,
      };
    case "paid_twice":
      return {
        title: "Paid twice?",
        body: `${name} took ${amountLabel} for an order that was already marked paid. If the customer paid twice, refund this payment. The order stays as it is.`,
        keepLabel: "Not a double payment",
        pushBody: `may have been paid twice. Check it on the orders board`,
      };
  }
}

/** Why the gateway didn't take a refund. Whatever the reason, no money has moved. */
export type RefundFailure = "insufficient_balance" | "refused" | "unavailable";

export function refundFailedMessage(
  reason: string | null | undefined,
  gateway: OnlineGateway | null | undefined = "razorpay",
): string {
  const name = onlineGatewayName(gateway);
  switch (reason) {
    case "insufficient_balance":
      return `${name} couldn't refund this: your ${name} balance is too low. Add funds in ${name} or wait for more payments, then try again. No money has moved.`;
    case "unavailable":
      return `We couldn't reach ${name}, so nothing has been refunded yet. Please try again.`;
    default:
      return `${name} didn't accept this refund. No money has moved. You can try again, or refund from your ${name} dashboard.`;
  }
}
