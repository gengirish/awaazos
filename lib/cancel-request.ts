/**
 * The buyer asks the store to cancel an order they can no longer cancel themselves
 * (pure, client-safe). Phase 3 of buyer cancel; phase 1 is lib/buyer-cancel.ts.
 *
 * Rules:
 * 1. Only where the buyer can't cancel directly (`buyerCanCancel` is false: accepted, paid,
 *    claimed or past the pre-order's cut-off) and the order is still live: PLACED or CONFIRMED,
 *    not handed over, not lapsed. One request per order: `cancelRequestedAt` stays set for good.
 * 2. A reason from `BUYER_CANCEL_REASONS` is required; a note (≤ 200) only with "other", PII-grade
 *    as in phase 1: never in a log, push, Sentry or error body.
 * 3. Asking changes nothing else: stock stays held, money stays where it is, the order keeps its
 *    stage. Only the seller decides, so a refund is always the seller's (their Cancel dialog).
 * 4. The request is open while asked, not kept and the order not yet CANCELLED or DELIVERED
 *    (`cancelRequestOpen`). The board lists an open one under To accept with "Customer asks to
 *    cancel" and two answers: Cancel order (the normal cancel, refund included, reason preset to
 *    "Customer asked to cancel") or Keep order (`keep_order`, stamps `cancelRequestKeptAt`).
 *    Until it is answered the order's other steps wait (`availableOrderActions` offers only
 *    cancel and keep_order, and `checkOrderAction` agrees), so bulk actions skip it too. The one
 *    exception is `deliver` on the server, for the rider's "Delivered" link: a handover closes it.
 * 5. "Reopen order" refuses an order cancelled while the buyer's request was open
 *    (409 `buyer_cancelled`, as for a buyer's own cancel): the buyer withdrew it.
 *
 * The write is `requestCancelByBuyer` (lib/drops.ts): one conditional `updateMany`, so two taps
 * or a seller's answer at the same moment never make two requests.
 */

import type { FulfilmentStatus } from "@prisma/client";

import { buyerCanCancel, type BuyerCancelFields } from "@/lib/buyer-cancel";

export type CancelRequestFields = BuyerCancelFields & {
  cancelRequestedAt: Date | string | null;
  cancelRequestKeptAt: Date | string | null;
};

/** Rule 1. `live` is the page's own "still going" (not lapsed, not handed over or received). */
export function buyerCanRequestCancel(
  order: CancelRequestFields,
  drop: { closesAt: Date } | null,
  live: boolean,
  now: Date = new Date(),
): boolean {
  if (!live) return false;
  if (order.fulfilmentStatus !== "PLACED" && order.fulfilmentStatus !== "CONFIRMED") return false;
  if (order.cancelRequestedAt) return false;
  return !buyerCanCancel(order, drop, now);
}

/** Rule 4: the seller still has to answer it. */
export function cancelRequestOpen(o: {
  fulfilmentStatus: FulfilmentStatus | string | null;
  cancelRequestedAt?: Date | string | null;
  cancelRequestKeptAt?: Date | string | null;
}): boolean {
  if (!o.cancelRequestedAt || o.cancelRequestKeptAt) return false;
  return o.fulfilmentStatus === "PLACED" || o.fulfilmentStatus === "CONFIRMED";
}

/** What the buyer's page says about their request: waiting, kept, or nothing to say. */
export function cancelRequestState(o: {
  fulfilmentStatus: FulfilmentStatus | string | null;
  cancelRequestedAt?: Date | string | null;
  cancelRequestKeptAt?: Date | string | null;
}): "asked" | "kept" | null {
  if (!o.cancelRequestedAt) return null;
  if (o.cancelRequestKeptAt) return "kept";
  return cancelRequestOpen(o) ? "asked" : null;
}
