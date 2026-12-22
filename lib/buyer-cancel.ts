/**
 * A buyer cancels their own storefront order (pure, client-safe).
 *
 * Rules:
 * 1. Only an order nobody has acted on: the seller hasn't accepted it (`PLACED`), it isn't
 *    paid, the buyer hasn't said "I've paid" (no claim, no UTR) and no payment issue is open.
 *    Paid orders are always CONFIRMED (`markOrderPaid`), so a buyer cancel never refunds.
 * 2. A pre-order only until its cut-off (`closesAt`): after that the seller plans quantities.
 *    An everyday menu order has no cut-off; acceptance is its line.
 * 3. A reason is required (`BUYER_CANCEL_REASONS`); a note only with "other", ≤ 200 chars.
 *    The note is the buyer's free text: PII-grade, never in a log, push, Sentry or error body.
 * 4. Stock comes back by itself (sold counts are derived, lib/drops.ts rule 3). DailySummary is
 *    untouched: an unpaid order was never credited.
 * 5. A capture that lands after the cancel (Razorpay / Cashfree window still open) takes the
 *    existing `paid_after_cancel` path: the seller is asked to refund it.
 * 6. The seller can't "Reopen" an order the buyer cancelled (`uncancel` → 409 buyer_cancelled).
 *
 * The write is `cancelOrderByBuyer` (lib/drops.ts): one conditional `updateMany` on rule 1, so
 * a seller tapping Accept at the same moment wins or loses cleanly (`already_accepted`).
 */

import type { FulfilmentStatus, PaymentStatus } from "@prisma/client";

export const BUYER_CANCEL_REASONS = [
  { code: "mistake", label: "Ordered by mistake" },
  { code: "change_order", label: "Want to change my order" },
  { code: "timing", label: "Time or date doesn't suit me" },
  { code: "payment_trouble", label: "Trouble paying" },
  { code: "other", label: "Other" },
] as const;

export type BuyerCancelReason = (typeof BUYER_CANCEL_REASONS)[number]["code"];

export const BUYER_CANCEL_REASON_CODES = BUYER_CANCEL_REASONS.map((r) => r.code) as [
  BuyerCancelReason,
  ...BuyerCancelReason[],
];

export const CANCEL_NOTE_MAX = 200;

/** Who cancelled, as stored in `Transaction.cancelledBy`. Null = an older row (the seller). */
export type CancelledBy = "buyer" | "seller";

export function isBuyerCancelReason(code: unknown): code is BuyerCancelReason {
  return typeof code === "string" && (BUYER_CANCEL_REASON_CODES as readonly string[]).includes(code);
}

/** The label for a stored reason code; null for an unknown or missing one (read leniently). */
export function buyerCancelReasonLabel(code: string | null | undefined): string | null {
  return BUYER_CANCEL_REASONS.find((r) => r.code === code)?.label ?? null;
}

export function cancelledByBuyer(o: { fulfilmentStatus: FulfilmentStatus | null; cancelledBy: string | null }): boolean {
  return o.fulfilmentStatus === "CANCELLED" && o.cancelledBy === "buyer";
}

export type BuyerCancelFields = {
  fulfilmentStatus: FulfilmentStatus | null;
  paymentStatus: PaymentStatus;
  upiRef: string | null;
  paymentClaimedAt: Date | null;
  paymentIssue: string | null;
};

/** Rules 1 and 2: may this buyer cancel this order now? `drop` is null for a menu order. */
export function buyerCanCancel(
  order: BuyerCancelFields,
  drop: { closesAt: Date } | null,
  now: Date = new Date(),
): boolean {
  if (order.fulfilmentStatus !== "PLACED") return false;
  if (order.paymentStatus !== "PENDING") return false;
  if (order.upiRef || order.paymentClaimedAt) return false;
  if (order.paymentIssue) return false;
  if (drop && now.getTime() >= drop.closesAt.getTime()) return false;
  return true;
}

/** Trim; empty → null; only "other" keeps a note. Length is checked by the route's schema. */
export function normaliseCancelNote(reason: BuyerCancelReason, note: string | null | undefined): string | null {
  if (reason !== "other") return null;
  const t = note?.trim() ?? "";
  return t ? t : null;
}
