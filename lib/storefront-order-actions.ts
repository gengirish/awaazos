/**
 * Vendor actions on a storefront order — shared by the drop orders board
 * (`/api/drops/[id]/orders/[orderId]`) and the "order from menu" board
 * (`/api/storefront-orders/[orderId]`).
 *
 *   confirm    PLACED → CONFIRMED
 *   mark_paid  markOrderPaid (credits DailySummary once; PLACED → CONFIRMED) — "Payment received"
 *   reject_payment  "Not received": clears the buyer's "I've paid" claim (and any
 *              UTR), stamps paymentRejectedAt. mark_paid, reject_payment and cancel
 *              also drop the buyer's payment screenshot (lib/payment-proof.ts). The order stops holding stock once
 *              its 15-minute window has passed; a new claim then needs a UTR.
 *   cancel     cancelOrder (reverses revenue if it was paid; vendor refunds via UPI), with the
 *              seller's optional `cancelReason` (lib/seller-cancel.ts), which the buyer sees
 *   mark_ready packed and waiting ("Mark ready"): PLACED|CONFIRMED → CONFIRMED,
 *              stamps readyAt. Marking it again restamps.
 *   unready    "Not ready": clears readyAt and outForDeliveryAt (+ riderName) on a
 *              CONFIRMED order, back to Preparing.
 *   dispatch   a DELIVERY order handed to a rider: PLACED|CONFIRMED → CONFIRMED,
 *              stamps outForDeliveryAt (+ riderName). Sending it again restamps.
 *   deliver    PLACED|CONFIRMED → DELIVERED; unpaid CASH is marked paid in the same txn
 *   undeliver  DELIVERED → CONFIRMED (mistake fix; payment untouched)
 *   mark_unpaid  "Not paid yet" (mistake fix): markOrderUnpaid reverses exactly what
 *              mark_paid booked (PAID → PENDING, paidAt, DailySummary). Manual
 *              payments only: never an order Razorpay paid (409 paid_online).
 *   uncancel   "Reopen order" (mistake fix): reopenCancelledOrder, CANCELLED →
 *              CONFIRMED (PAID again if it was paid), only while it still fits
 *              the drop's caps and the stock (409 sold_out / out_of_stock), never
 *              one Razorpay paid (409 paid_online), never one the buyer cancelled
 *              (409 buyer_cancelled). Not on a frozen drop.
 *   refund_payment_issue  Razorpay accepted a refund of the flagged payment: clears the
 *              issue. Fulfilment and DailySummary are untouched (that payment was never credited).
 *   keep_payment_issue    the seller keeps the order or sorts it out in Razorpay: clears the issue.
 *   keep_order  "Keep order": the seller's answer to the buyer's cancel request (lib/cancel-request.ts):
 *              stamps cancelRequestKeptAt, only while the request is open. Until a request is
 *              answered only cancel, keep_order and the payment-issue answers apply (never bulk).
 *   refund_now  "Refund now" on a cancelled order whose refund was left to the seller: records the
 *              refund the gateway made or already had (lib/storefront-order-refund.ts), so the order
 *              reads "Refunded". Nothing else changes: it was REFUNDED and DailySummary reversed at cancel.
 *
 * Money leaving through Razorpay happens before this, in lib/storefront-order-refund.ts.
 *
 * Corrective actions are per order only: bulk (lib/order-bulk.ts) stays forward-only.
 *
 * While a Razorpay store's new order waits for the buyer to pay, only cancel
 * applies (`isAwaitingOnlinePay`), so a stale board can't make it hold stock for good.
 *
 * Every read and write is pinned to a compound scope
 * `{ id, vendorId, source: "STOREFRONT", dropId }` — `dropId: null` for a menu
 * order — so a forged id from another tenant, another drop, or a counter sale
 * never matches (the caller turns that into a 404). Money moves only through
 * markOrderPaid / cancelOrder in lib/drops.ts, which keep DailySummary right.
 *
 * The pure pre-flight (`checkOrderAction`, incl. the frozen-drop rule) lives in
 * lib/drops-board.ts so the client can import it; it is re-exported here.
 */

import type { DropStatus, Prisma } from "@prisma/client";

import {
  cancelOrder,
  generateOrderToken,
  markOrderPaid,
  markOrderUnpaid,
  orderDisplayState,
  reopenCancelledOrder,
} from "@/lib/drops";
import { checkOrderAction, isAwaitingOnlinePay, type OrderAction } from "@/lib/drops-board";
import { boardOrderSelect, type BoardOrderRow } from "@/lib/drops-board-server";
import { paidOnlineVia, parsePaymentIssue, refundLeftToSeller, type RefundFailure } from "@/lib/payment-issue";
import { deletePaymentProofInBackground } from "@/lib/payment-proof";
import { ONLINE_PAYMENT_VENDOR_SELECT, vendorTakesOnlinePayment } from "@/lib/online-payment";
import type { SellerCancelReason } from "@/lib/seller-cancel";

export { ORDER_ACTIONS, checkOrderAction, type OrderAction } from "@/lib/drops-board";

export type StorefrontOrderScope = {
  id: string;
  vendorId: string;
  source: "STOREFRONT";
  /** The drop this order must belong to, or null for an "order from menu" order. */
  dropId: string | null;
};

export type OrderActionErrorCode =
  | "Not found"
  | "drop_frozen"
  | "invalid_state"
  | "manager_required"
  | "refund_failed"
  /** mark_unpaid / uncancel on an order Razorpay paid. */
  | "paid_online"
  /** uncancel: the buyer cancelled it (lib/buyer-cancel.ts rule 6). */
  | "buyer_cancelled"
  /** uncancel: a drop order no longer fits the drop's caps or its stock. */
  | "sold_out"
  /** uncancel: a menu order no longer fits the stock. */
  | "out_of_stock";

/** Thrown inside the transaction so it rolls back; routes map it to `{ error: code }`. */
export class OrderActionError extends Error {
  constructor(
    public readonly status: 403 | 404 | 409,
    public readonly code: OrderActionErrorCode,
    /** refund_failed only: why Razorpay didn't take it (lib/payment-issue.ts). */
    public readonly reason?: RefundFailure,
  ) {
    super(code);
    this.name = "OrderActionError";
  }
}

export function storefrontOrderScope(args: {
  orderId: string;
  vendorId: string;
  dropId: string | null;
}): StorefrontOrderScope {
  return { id: args.orderId, vendorId: args.vendorId, source: "STOREFRONT", dropId: args.dropId };
}

/**
 * Apply one vendor action inside `tx` (the caller owns the `prisma.$transaction`).
 *
 * `dropStatus` is the stored status of the order's drop (the caller has already
 * loaded the drop with a compound vendorId filter and 404'd if missing), or
 * null for a menu order. Returns the updated row in board shape; throws
 * OrderActionError (404 not in scope, 409 drop_frozen / invalid_state).
 *
 * The pre-flight gives a clean 409 for obvious cases; the conditional
 * `updateMany` writes are what stop two phones double-applying.
 */
export async function applyStorefrontOrderAction(
  tx: Prisma.TransactionClient,
  args: {
    scope: StorefrontOrderScope;
    action: OrderAction;
    dropStatus: DropStatus | null;
    /** dispatch only: the saved rider it went with ("Send to Ramesh"); omitted = unnamed. */
    riderName?: string | null;
    /** A refund the gateway already accepted for this action (lib/storefront-order-refund.ts). */
    razorpayRefundId?: string;
    cashfreeRefundId?: string;
    /** cancel only: the seller chose "Cancel anyway, I'll refund it myself". */
    manualRefund?: boolean;
    /** cancel only: the seller's reason code, already checked against SELLER_CANCEL_REASON_CODES. */
    cancelReason?: SellerCancelReason;
    now?: Date;
  },
): Promise<BoardOrderRow> {
  const { scope, action, dropStatus } = args;
  const { vendorId, id: transactionId } = scope;

  const order = await tx.transaction.findFirst({
    where: scope,
    select: {
      fulfilmentStatus: true,
      paymentStatus: true,
      paymentMethod: true,
      fulfilmentType: true,
      readyAt: true,
      outForDeliveryAt: true,
      riderToken: true,
      paymentProofUrl: true,
      razorpayPaymentId: true,
      razorpayRefundId: true,
      cashfreePaymentId: true,
      cashfreeRefundId: true,
      paymentIssue: true,
      cancelledBy: true,
      cancelRequestedAt: true,
      cancelRequestKeptAt: true,
      upiRef: true,
      paymentClaimedAt: true,
      createdAt: true,
      vendor: { select: ONLINE_PAYMENT_VENDOR_SELECT },
    },
  });
  if (!order) throw new OrderActionError(404, "Not found");

  const paymentIssue = parsePaymentIssue(order.paymentIssue);
  const now = args.now ?? new Date();
  const check = checkOrderAction(action, dropStatus, {
    fulfilmentStatus: order.fulfilmentStatus,
    paymentStatus: order.paymentStatus,
    fulfilmentType: order.fulfilmentType,
    paymentIssue,
    awaitingOnlinePay: isAwaitingOnlinePay({
      displayState: orderDisplayState(order, now),
      fulfilmentStatus: order.fulfilmentStatus,
      onlineStore: vendorTakesOnlinePayment(order.vendor, now),
    }),
    paidOnline: paidOnlineVia(order) !== null,
    cancelledBy: order.cancelledBy,
    cancelRequestedAt: order.cancelRequestedAt,
    cancelRequestKeptAt: order.cancelRequestKeptAt,
    refundLeft: refundLeftToSeller(order),
  });
  if (!check.ok) throw new OrderActionError(409, check.error);

  let applied = false;
  switch (action) {
    case "confirm": {
      const r = await tx.transaction.updateMany({
        where: { ...scope, fulfilmentStatus: "PLACED" },
        data: { fulfilmentStatus: "CONFIRMED" },
      });
      applied = r.count === 1;
      break;
    }
    case "mark_paid": {
      // Order already verified in this txn against the full compound scope.
      applied = await markOrderPaid(tx, { vendorId, transactionId, now: args.now });
      break;
    }
    case "reject_payment": {
      const r = await tx.transaction.updateMany({
        where: {
          ...scope,
          paymentStatus: "PENDING",
          fulfilmentStatus: { not: "CANCELLED" },
          OR: [{ paymentClaimedAt: { not: null } }, { upiRef: { not: null } }],
        },
        data: { paymentClaimedAt: null, upiRef: null, paymentRejectedAt: args.now ?? new Date() },
      });
      applied = r.count === 1;
      break;
    }
    case "cancel": {
      // The buyer's online payment landed after the refund step looked: the order must
      // not read "refunded" with the money still at the gateway. The next tap refunds.
      const refunded = args.razorpayRefundId || args.cashfreeRefundId;
      if (
        order.paymentStatus === "PAID" &&
        (order.razorpayPaymentId || order.cashfreePaymentId) &&
        !refunded &&
        !args.manualRefund
      ) {
        throw new OrderActionError(409, "invalid_state");
      }
      applied = await cancelOrder(tx, {
        vendorId,
        transactionId,
        razorpayRefundId: args.razorpayRefundId,
        cashfreeRefundId: args.cashfreeRefundId,
        reason: args.cancelReason ?? null,
        now: args.now,
      });
      // Cancelling is the answer to a late payment. A second payment still needs its own.
      if (applied && paymentIssue === "paid_late_oversold") {
        await tx.transaction.updateMany({ where: scope, data: { paymentIssue: null, paymentIssueAt: null } });
      }
      break;
    }
    case "mark_ready": {
      const r = await tx.transaction.updateMany({
        where: { ...scope, fulfilmentStatus: { in: ["PLACED", "CONFIRMED"] } },
        data: { fulfilmentStatus: "CONFIRMED", readyAt: args.now ?? new Date() },
      });
      applied = r.count === 1;
      break;
    }
    case "unready": {
      const r = await tx.transaction.updateMany({
        where: {
          ...scope,
          fulfilmentStatus: "CONFIRMED",
          OR: [{ readyAt: { not: null } }, { outForDeliveryAt: { not: null } }],
        },
        data: { readyAt: null, outForDeliveryAt: null, riderName: null },
      });
      applied = r.count === 1;
      break;
    }
    case "dispatch": {
      const r = await tx.transaction.updateMany({
        where: { ...scope, fulfilmentType: "DELIVERY", fulfilmentStatus: { in: ["PLACED", "CONFIRMED"] } },
        data: {
          fulfilmentStatus: "CONFIRMED",
          outForDeliveryAt: args.now ?? new Date(),
          riderName: args.riderName?.trim() || null,
        },
      });
      applied = r.count === 1;
      break;
    }
    case "deliver": {
      const r = await tx.transaction.updateMany({
        where: { ...scope, fulfilmentStatus: { in: ["PLACED", "CONFIRMED"] } },
        // deliveredAt: when the goods left the shelf (lib/inventory.ts rule 2b).
        data: { fulfilmentStatus: "DELIVERED", deliveredAt: args.now ?? new Date() },
      });
      applied = r.count === 1;
      if (applied && order.paymentMethod === "CASH" && order.paymentStatus !== "PAID") {
        // Pay-on-delivery collected at the door. A false here means a
        // concurrent tap already marked it paid — fine either way.
        await markOrderPaid(tx, { vendorId, transactionId, now: args.now });
      }
      break;
    }
    case "undeliver": {
      const r = await tx.transaction.updateMany({
        where: { ...scope, fulfilmentStatus: "DELIVERED" },
        data: { fulfilmentStatus: "CONFIRMED", deliveredAt: null },
      });
      applied = r.count === 1;
      break;
    }
    case "refund_payment_issue": {
      if (!args.razorpayRefundId && !args.cashfreeRefundId) throw new OrderActionError(409, "invalid_state");
      const r = await tx.transaction.updateMany({
        where: { ...scope, paymentIssue: { in: ["paid_after_cancel", "paid_twice"] } },
        data: {
          paymentIssue: null,
          paymentIssueAt: null,
          ...(args.razorpayRefundId ? { razorpayRefundId: args.razorpayRefundId } : {}),
          ...(args.cashfreeRefundId ? { cashfreeRefundId: args.cashfreeRefundId } : {}),
        },
      });
      applied = r.count === 1;
      break;
    }
    case "keep_payment_issue": {
      const r = await tx.transaction.updateMany({
        where: { ...scope, paymentIssue: { not: null } },
        data: { paymentIssue: null, paymentIssueAt: null },
      });
      applied = r.count === 1;
      break;
    }
    case "keep_order": {
      const r = await tx.transaction.updateMany({
        where: {
          ...scope,
          fulfilmentStatus: { in: ["PLACED", "CONFIRMED"] },
          cancelRequestedAt: { not: null },
          cancelRequestKeptAt: null,
        },
        data: { cancelRequestKeptAt: args.now ?? new Date() },
      });
      applied = r.count === 1;
      break;
    }
    case "refund_now": {
      // Exactly one gateway's refund id, and only onto an order that still has neither:
      // two phones tapping at once record one refund, the other gets a 409.
      if (!args.razorpayRefundId === !args.cashfreeRefundId) throw new OrderActionError(409, "invalid_state");
      const r = await tx.transaction.updateMany({
        where: {
          ...scope,
          fulfilmentStatus: "CANCELLED",
          paymentStatus: "REFUNDED",
          razorpayRefundId: null,
          cashfreeRefundId: null,
          ...(args.razorpayRefundId ? { razorpayPaymentId: { not: null } } : { cashfreePaymentId: { not: null } }),
        },
        data: args.razorpayRefundId ? { razorpayRefundId: args.razorpayRefundId } : { cashfreeRefundId: args.cashfreeRefundId },
      });
      applied = r.count === 1;
      break;
    }
    case "mark_unpaid": {
      // Order already verified in this txn against the full compound scope.
      applied = await markOrderUnpaid(tx, { vendorId, transactionId });
      break;
    }
    case "uncancel": {
      const r = await reopenCancelledOrder(tx, { vendorId, transactionId, now: args.now });
      if (!r.ok && r.code !== "invalid_state") throw new OrderActionError(409, r.code);
      applied = r.ok;
      break;
    }
  }
  if (!applied) throw new OrderActionError(409, "invalid_state");

  // A delivery placed before rider links existed gets one when it is confirmed
  // (incl. by being paid) or sent out. `riderToken: null` in the where keeps the first one minted.
  const confirms =
    action === "confirm" || action === "mark_paid" || action === "mark_ready" || action === "dispatch" || action === "uncancel";
  if (confirms && order.fulfilmentType === "DELIVERY" && !order.riderToken) {
    await tx.transaction.updateMany({ where: { ...scope, riderToken: null }, data: { riderToken: generateOrderToken() } });
  }

  // The seller has answered the buyer's claim (or dropped the order): the
  // payment screenshot has done its job and is PII, so it goes (lib/payment-proof.ts).
  const answersClaim = action === "mark_paid" || action === "reject_payment" || action === "cancel";
  if (answersClaim && order.paymentProofUrl) {
    await tx.transaction.updateMany({ where: { ...scope, paymentProofUrl: { not: null } }, data: { paymentProofUrl: null } });
    deletePaymentProofInBackground(order.paymentProofUrl);
  }

  return tx.transaction.findFirstOrThrow({ where: scope, select: boardOrderSelect });
}
