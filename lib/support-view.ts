import type { FulfilmentStatus, FulfilmentType, OrderSource, PaymentStatus } from "@prisma/client";

/**
 * Read-only support view (docs/SUPPORT_VIEW_PLAN.md step 2): what support sees
 * of one store's orders at /admin/vendors/[id]/support. Pure and client-safe;
 * the reads are lib/support-view-server.ts, the grant rules lib/support-access.ts.
 *
 * 1. Nothing here or in the server module ever carries a buyer's name, full
 *    phone, address, UTR, notes, payment screenshot, Customer row or email,
 *    nor cost price. The buyer's phone reaches support as its last 4 digits
 *    only, cut in SQL, so the full number never enters the support request.
 * 2. Support reads a store only while its owner's grant is live; each screen
 *    load writes one log row first, then reads (lib/support-access-server.ts).
 * 3. Never the seller's own list functions (`listVendorTransactions` returns
 *    whole rows): only the hand-written selects in the server module.
 * 4. Same filters as the seller's /transactions, 50 bills a page.
 */

export const SUPPORT_ORDERS_PAGE_SIZE = 50;

/** What kind of bill it is, in the seller's words ("Pre-order" for a drop: CLAUDE.md, store wording). */
export function supportOrderKind(row: { source: OrderSource; dropId: string | null }): string {
  if (row.source !== "STOREFRONT") return "Counter sale";
  return row.dropId ? "Pre-order" : "Menu order";
}

export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = {
  PENDING: "Not paid",
  PAID: "Paid",
  FAILED: "Failed",
  REFUNDED: "Refunded",
};

export type SupportOrderTimes = {
  createdAt: Date;
  paidAt: Date | null;
  paymentClaimedAt: Date | null;
  paymentRejectedAt: Date | null;
  readyAt: Date | null;
  outForDeliveryAt: Date | null;
  deliveredAt: Date | null;
  buyerReceivedAt: Date | null;
  cancelledAt: Date | null;
  fulfilmentStatus: FulfilmentStatus | null;
  fulfilmentType: FulfilmentType | null;
};

/**
 * The order's story as stamped times, oldest first: what a seller's question is
 * usually about ("she says she paid"). Only stamps that are set.
 */
export function supportOrderEvents(row: SupportOrderTimes): { label: string; at: Date }[] {
  const pickup = row.fulfilmentType === "PICKUP";
  const events: { label: string; at: Date | null }[] = [
    { label: "Placed", at: row.createdAt },
    { label: "Buyer said paid", at: row.paymentClaimedAt },
    { label: "Seller: not received", at: row.paymentRejectedAt },
    { label: "Marked paid", at: row.paidAt },
    { label: "Marked ready", at: row.readyAt },
    { label: "Out for delivery", at: row.outForDeliveryAt },
    { label: "Buyer said received", at: row.buyerReceivedAt },
    { label: pickup ? "Picked up" : "Handed over", at: row.deliveredAt },
    { label: "Cancelled", at: row.cancelledAt },
  ];
  return events
    .filter((e): e is { label: string; at: Date } => e.at !== null)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** A buyer's "I've paid" waiting on the seller: claimed, not rejected after it, not paid. */
export function paymentClaimWaiting(row: {
  paymentStatus: PaymentStatus;
  paymentClaimedAt: Date | null;
  paymentRejectedAt: Date | null;
}): boolean {
  if (row.paymentStatus === "PAID" || !row.paymentClaimedAt) return false;
  return !row.paymentRejectedAt || row.paymentRejectedAt < row.paymentClaimedAt;
}

/** The page's own links: the Orders list with its filters, or one bill. */
export function supportViewHref(
  vendorId: string,
  params: Record<string, string | number | undefined> = {},
): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") sp.set(k, String(v));
  }
  const qs = sp.toString();
  return `/admin/vendors/${encodeURIComponent(vendorId)}/support${qs ? `?${qs}` : ""}`;
}
