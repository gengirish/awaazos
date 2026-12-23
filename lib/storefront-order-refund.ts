/**
 * The part of a board action that moves real money, run BEFORE the action's
 * database transaction: a gateway call has no place inside one. The gateway is
 * the one that took the payment (Razorpay or Cashfree, lib/payment-issue.ts keys).
 *
 *   cancel                a paid order with an online payment: refund, then cancel
 *   refund_payment_issue  refund the flagged payment; the order itself is untouched
 *   keep_payment_issue    no money moves, but the same people decide it
 *   refund_now            a cancelled order whose refund is still owed (`refundLeftToSeller`):
 *                         the seller chose "I'll refund it myself", often because the gateway
 *                         refused (balance too low). The refund calls read existing refunds first,
 *                         so one the seller already made on the gateway's dashboard is found and
 *                         recorded, never paid again; otherwise the refund is made now.
 *
 * All of it needs MANAGER, though a plain cancel is CASHIER. The order is read with
 * the action's compound scope, so another tenant's id is a 404 before the role check.
 *
 * A refund the gateway accepted but we failed to record (a crash, a lost connection)
 * is safe to retry: `refundPaymentViaRazorpay` / `refundOrderViaCashfree` find it and
 * never pay twice. Two phones racing end the same way: one refund, and one 409 from
 * the conditional write.
 */

import { checkOrderAction, type OrderAction } from "@/lib/drops-board";
import {
  cashfreePaymentKey,
  issueOffersRefund,
  paidOnlineVia,
  parsePaymentIssue,
  refundLeftToSeller,
} from "@/lib/payment-issue";
import { prisma } from "@/lib/prisma";
import { OrderActionError, type StorefrontOrderScope } from "@/lib/storefront-order-actions";
import {
  CashfreeRefundError,
  cashfreeRefundId,
  getVendorCashfreeCreds,
  refundOrderViaCashfree,
} from "@/lib/storefront-cashfree";
import { getVendorRazorpayCreds, RazorpayRefundError, refundPaymentViaRazorpay } from "@/lib/storefront-razorpay";

/**
 * "manual" is the seller's "Cancel anyway, I'll refund it myself". "razorpay" is the
 * wire name for "refund through the gateway that took it", Cashfree included.
 */
export type RefundMode = "razorpay" | "manual";

export type PreparedMoney = { razorpayRefundId?: string; cashfreeRefundId?: string; manualRefund?: boolean };

/** The payment to refund, by the gateway that took it. */
type RefundTarget = { gateway: "razorpay"; paymentId: string } | { gateway: "cashfree"; cashfreeOrderId: string; key: string };

/** One receipt per order; Razorpay treats it as the idempotency key for each payment. */
function refundReceipt(transactionId: string): string {
  return `rf-${transactionId}`;
}

async function refund(args: { scope: StorefrontOrderScope; target: RefundTarget; amountPaise: number }): Promise<PreparedMoney> {
  const { target } = args;
  if (target.gateway === "cashfree") {
    return { cashfreeRefundId: await refundCashfree({ ...args, cashfreeOrderId: target.cashfreeOrderId, key: target.key }) };
  }
  return { razorpayRefundId: await refundRazorpay({ ...args, paymentId: target.paymentId }) };
}

async function refundCashfree(args: {
  scope: StorefrontOrderScope;
  cashfreeOrderId: string;
  key: string;
  amountPaise: number;
}): Promise<string> {
  const { vendorId, id: transactionId } = args.scope;
  const creds = await getVendorCashfreeCreds(vendorId);
  if (!creds) throw new OrderActionError(409, "refund_failed", "refused");
  try {
    const { refundId } = await refundOrderViaCashfree({
      creds,
      orderId: args.cashfreeOrderId,
      refundId: cashfreeRefundId(transactionId, args.key),
      amountPaise: args.amountPaise,
    });
    console.info(JSON.stringify({ event: "storefront_cashfree_refunded", vendorId, transactionId }));
    return refundId;
  } catch (err) {
    const reason = err instanceof CashfreeRefundError ? err.reason : "unavailable";
    console.warn(JSON.stringify({ event: "storefront_cashfree_refund_failed", vendorId, transactionId, reason }));
    throw new OrderActionError(409, "refund_failed", reason);
  }
}

async function refundRazorpay(args: { scope: StorefrontOrderScope; paymentId: string; amountPaise: number }): Promise<string> {
  const { vendorId, id: transactionId } = args.scope;
  const creds = await getVendorRazorpayCreds(vendorId);
  if (!creds) throw new OrderActionError(409, "refund_failed", "refused");
  try {
    const { refundId } = await refundPaymentViaRazorpay({
      creds,
      paymentId: args.paymentId,
      amountPaise: args.amountPaise,
      receipt: refundReceipt(transactionId),
      notes: { transactionId },
    });
    console.info(JSON.stringify({ event: "storefront_rzp_refunded", vendorId, transactionId, method: creds.kind }));
    return refundId;
  } catch (err) {
    const reason = err instanceof RazorpayRefundError ? err.reason : "unavailable";
    console.warn(JSON.stringify({ event: "storefront_rzp_refund_failed", vendorId, transactionId, method: creds.kind, reason }));
    throw new OrderActionError(409, "refund_failed", reason);
  }
}

export async function prepareOrderMoney(args: {
  scope: StorefrontOrderScope;
  action: OrderAction;
  refund?: RefundMode;
  /** MANAGER and up: `staffRoleAtLeast(ctx.staff.role, "MANAGER")`. */
  canRefund: boolean;
}): Promise<PreparedMoney> {
  const { scope, action } = args;
  if (action !== "cancel" && action !== "refund_payment_issue" && action !== "keep_payment_issue" && action !== "refund_now") {
    return {};
  }

  const order = await prisma.transaction.findFirst({
    where: scope,
    select: {
      totalPaise: true,
      paymentStatus: true,
      fulfilmentStatus: true,
      razorpayPaymentId: true,
      razorpayRefundId: true,
      cashfreeOrderId: true,
      cashfreePaymentId: true,
      cashfreeRefundId: true,
      paymentIssue: true,
      paymentIssuePaymentId: true,
      drop: { select: { status: true } },
    },
  });
  if (!order) throw new OrderActionError(404, "Not found");

  const paidOnline = order.paymentStatus === "PAID" && paidOnlineVia(order) !== null;
  // An order marked paid by hand has no online payment: its cancel is as it always was.
  if (action === "cancel" && !paidOnline) return {};

  if (!args.canRefund) throw new OrderActionError(403, "manager_required");

  const paymentIssue = parsePaymentIssue(order.paymentIssue);
  const refundLeft = refundLeftToSeller(order);
  const check = checkOrderAction(action, order.drop?.status ?? null, { ...order, paymentIssue, refundLeft });
  if (!check.ok) throw new OrderActionError(409, check.error);

  if (action === "keep_payment_issue") return {};
  if (action === "cancel" || action === "refund_now") {
    if (action === "cancel" && args.refund === "manual") return { manualRefund: true };
    const target = orderRefundTarget(order);
    if (!target) throw new OrderActionError(409, "invalid_state");
    return refund({ scope, target, amountPaise: order.totalPaise });
  }
  if (!issueOffersRefund(paymentIssue) || !order.paymentIssuePaymentId) {
    throw new OrderActionError(409, "invalid_state");
  }
  return refund({ scope, target: issueRefundTarget(order.paymentIssuePaymentId, order.cashfreeOrderId), amountPaise: order.totalPaise });
}

/** The order's own online payment, by the gateway that took it. */
function orderRefundTarget(order: { razorpayPaymentId: string | null; cashfreeOrderId: string | null }): RefundTarget | null {
  if (order.razorpayPaymentId) return { gateway: "razorpay", paymentId: order.razorpayPaymentId };
  if (order.cashfreeOrderId) {
    return { gateway: "cashfree", cashfreeOrderId: order.cashfreeOrderId, key: cashfreePaymentKey(order.cashfreeOrderId) };
  }
  return null;
}

/**
 * A flagged payment's gateway, from its key: `cf_<our Cashfree order id>` is
 * Cashfree's (and must be this order's own Cashfree order), anything else Razorpay's.
 */
function issueRefundTarget(key: string, cashfreeOrderId: string | null): RefundTarget {
  if (key.startsWith("cf_")) {
    if (!cashfreeOrderId || key !== cashfreePaymentKey(cashfreeOrderId)) throw new OrderActionError(409, "invalid_state");
    return { gateway: "cashfree", cashfreeOrderId, key };
  }
  return { gateway: "razorpay", paymentId: key };
}
