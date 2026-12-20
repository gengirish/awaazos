/**
 * What a captured online payment (the store's Razorpay or Cashfree) does to an
 * order, once the gateway's record checked out. The one path for every verify
 * route and webhook, so they can't disagree. Rules: lib/payment-issue.ts.
 *
 * Normally that is `markOrderPaid`. The three ways it goes wrong stay on the order
 * for the seller to answer. Everything is decided inside one transaction under the
 * locks placement takes (the drop row, then tracked items, then tracked sizes), so
 * "oversold" can't race a new order.
 * The first issue recorded stays until it is answered; the push goes out once.
 */

import type { Prisma } from "@prisma/client";

import { markOrderPaid, orderHoldsStock, soldQtyByDropItem } from "@/lib/drops";
import { bumpOrderSignal } from "@/lib/drops-signal";
import {
  lockTrackedMenuItems,
  lockTrackedVariants,
  stockLeftByMenuItem,
  stockLeftByVariant,
  type TrackedItem,
} from "@/lib/inventory-server";
import { cashfreePaymentKey, issueForUnappliedCapture, type PaymentIssue } from "@/lib/payment-issue";
import { prisma } from "@/lib/prisma";
import { notifyVendorInBackground, paymentIssuePayload } from "@/lib/push";

export type CaptureResult = {
  /** This call marked the order paid (false for a repeat, or if another path won). */
  marked: boolean;
  /** An issue this call recorded; null also when an earlier one is still open. */
  issue: PaymentIssue | null;
};

async function dropIsOversold(
  tx: Prisma.TransactionClient,
  dropId: string,
  dropItemIds: string[],
  now: Date,
): Promise<boolean> {
  if (dropItemIds.length === 0) return false;
  const items = await tx.dropItem.findMany({
    where: { id: { in: dropItemIds }, dropId, maxQty: { not: null } },
    select: { id: true, maxQty: true },
  });
  if (items.length === 0) return false;
  const sold = await soldQtyByDropItem(tx, dropId, now);
  return items.some((i) => (sold.get(i.id) ?? 0) > (i.maxQty ?? 0));
}

/**
 * Tracked stock (lib/inventory.ts) this paid order took below zero. Its units count
 * again once it is paid, so "left < 0" means the shelf can't cover it. A count the
 * counter had already oversold flags too: either way the seller has to look.
 */
async function trackedStockIsOversold(
  tx: Prisma.TransactionClient,
  vendorId: string,
  items: TrackedItem[],
  variants: TrackedItem[],
  now: Date,
): Promise<boolean> {
  const left = [
    ...(items.length ? (await stockLeftByMenuItem(tx, vendorId, items, now)).values() : []),
    ...(variants.length ? (await stockLeftByVariant(tx, vendorId, variants, now)).values() : []),
  ];
  return left.some((n) => n < 0);
}

/** The payment a gateway reported, as `markOrderPaid` records it. */
export type OnlineCapture =
  | { gateway: "razorpay"; razorpayOrderId: string; razorpayPaymentId: string | null }
  | { gateway: "cashfree"; cashfreeOrderId: string; cashfreePaymentId: string | null };

export async function applyRazorpayCapture(args: {
  vendorId: string;
  transactionId: string;
  razorpayOrderId: string;
  razorpayPaymentId: string | null;
  now?: Date;
}): Promise<CaptureResult> {
  const { razorpayOrderId, razorpayPaymentId, ...rest } = args;
  return applyOnlineCapture({ ...rest, capture: { gateway: "razorpay", razorpayOrderId, razorpayPaymentId } });
}

export async function applyOnlineCapture(args: {
  vendorId: string;
  transactionId: string;
  capture: OnlineCapture;
  now?: Date;
}): Promise<CaptureResult> {
  const { vendorId, transactionId, capture } = args;
  const now = args.now ?? new Date();
  // What markOrderPaid stores, and the key this payment is told apart by (lib/payment-issue.ts).
  const paidFields =
    capture.gateway === "razorpay"
      ? { razorpayOrderId: capture.razorpayOrderId, razorpayPaymentId: capture.razorpayPaymentId }
      : {
          cashfreeOrderId: capture.cashfreeOrderId,
          // A paid Cashfree order is always marked by a payment id: Cashfree's, or the
          // order id while Cashfree hasn't listed the payment yet (one payment per order).
          cashfreePaymentId: capture.cashfreePaymentId ?? capture.cashfreeOrderId,
        };
  const paymentKey =
    capture.gateway === "razorpay" ? capture.razorpayPaymentId : cashfreePaymentKey(capture.cashfreeOrderId);
  const where = { id: transactionId, vendorId, source: "STOREFRONT" as const };

  const { result, notify } = await prisma.$transaction(async (tx) => {
    const none = { result: { marked: false, issue: null } as CaptureResult, notify: null };
    const head = await tx.transaction.findFirst({ where, select: { dropId: true } });
    if (!head) return none;
    if (head.dropId) {
      await tx.$queryRaw`SELECT id FROM drops WHERE id = ${head.dropId} AND "vendorId" = ${vendorId} FOR UPDATE`;
    }

    // Read under the lock: a seller's tap may have just changed it.
    const order = await tx.transaction.findFirstOrThrow({
      where,
      select: {
        billNumber: true,
        totalPaise: true,
        createdAt: true,
        paymentMethod: true,
        paymentStatus: true,
        fulfilmentStatus: true,
        upiRef: true,
        paymentClaimedAt: true,
        razorpayPaymentId: true,
        cashfreeOrderId: true,
        cashfreePaymentId: true,
        paymentIssue: true,
        paymentIssuePaymentId: true,
        orderItems: { select: { dropItemId: true, menuItemId: true, variantId: true } },
      },
    });
    const holdLapsed = !orderHoldsStock(order, now);
    // A lapsed hold gave its stock back, so paying now can take more than is left.
    // Lock tracked rows in placement's order (after the drop row): items, then sizes.
    let trackedItems: TrackedItem[] = [];
    let trackedVariants: TrackedItem[] = [];
    if (holdLapsed) {
      trackedItems = await lockTrackedMenuItems(
        tx,
        vendorId,
        order.orderItems.flatMap((i) => (i.menuItemId ? [i.menuItemId] : [])),
      );
      trackedVariants = await lockTrackedVariants(
        tx,
        vendorId,
        order.orderItems.flatMap((i) => (i.variantId ? [i.variantId] : [])),
      );
    }

    const marked = await markOrderPaid(tx, { vendorId, transactionId, ...paidFields, now });

    let issue: PaymentIssue | null = null;
    if (marked) {
      // A late payment oversells a drop's cap or tracked stock (menu or drop); else it is just a payment.
      const itemIds = order.orderItems.flatMap((i) => (i.dropItemId ? [i.dropItemId] : []));
      if (
        holdLapsed &&
        ((head.dropId && (await dropIsOversold(tx, head.dropId, itemIds, now))) ||
          (await trackedStockIsOversold(tx, vendorId, trackedItems, trackedVariants, now)))
      ) {
        issue = "paid_late_oversold";
      }
    } else {
      issue = issueForUnappliedCapture(order, paymentKey);
    }
    if (!issue) return { result: { marked, issue: null }, notify: null };

    const recorded = await tx.transaction.updateMany({
      where: {
        ...where,
        paymentIssue: null,
        // NULL never matches `not`, so say it out loud.
        OR: [{ paymentIssuePaymentId: null }, { paymentIssuePaymentId: { not: paymentKey ?? "" } }],
      },
      data: { paymentIssue: issue, paymentIssuePaymentId: paymentKey, paymentIssueAt: now },
    });
    if (recorded.count === 0) return { result: { marked, issue: null }, notify: null };
    return {
      result: { marked, issue },
      notify: { billNumber: order.billNumber, totalPaise: order.totalPaise, dropId: head.dropId, issue },
    };
  });

  if (notify) {
    console.warn(
      JSON.stringify({ event: "storefront_online_payment_issue", gateway: capture.gateway, vendorId, transactionId, issue: notify.issue }),
    );
    void bumpOrderSignal(vendorId);
    notifyVendorInBackground(vendorId, paymentIssuePayload(notify));
  }
  return result;
}
