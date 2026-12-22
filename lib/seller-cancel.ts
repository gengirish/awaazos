/**
 * The seller's reason for cancelling a storefront order, shown to the buyer (pure, client-safe).
 *
 * Rules:
 * 1. Optional. The Cancel dialog offers `SELLER_CANCEL_REASONS`; no pick = no reason, as before.
 * 2. A fixed list of codes, no free text: the buyer reads it on their order page, so nothing a
 *    seller types reaches a buyer through us (the seller's own WhatsApp message is theirs).
 * 3. Offered only where it can be true (`sellerCancelReasonsFor`): "Can't deliver there" on a
 *    delivery order, "Not paid" on an unpaid one. The server takes any code on the list.
 * 4. Stored in the same columns as a buyer cancel (`Transaction.cancelReason`, `cancelledBy`
 *    "seller"), so the reason belongs to whoever cancelled; `cancelNote` stays null.
 *    "Reopen order" clears all three (`reopenCancelledOrder`).
 * 5. The buyer's words (`buyerLabel`) read on their own ("Sold out") and after "has been
 *    cancelled:" in the seller's WhatsApp text; "other" says nothing beyond "The store cancelled".
 */

export const SELLER_CANCEL_REASONS = [
  { code: "sold_out", label: "Sold out", buyerLabel: "Sold out" },
  { code: "cant_deliver", label: "Can't deliver there", buyerLabel: "Can't deliver to your address" },
  { code: "not_paid", label: "Not paid", buyerLabel: "Payment not received" },
  { code: "buyer_asked", label: "Customer asked to cancel", buyerLabel: "As you asked" },
  { code: "other", label: "Other", buyerLabel: null },
] as const;

export type SellerCancelReason = (typeof SELLER_CANCEL_REASONS)[number]["code"];

export const SELLER_CANCEL_REASON_CODES = SELLER_CANCEL_REASONS.map((r) => r.code) as [
  SellerCancelReason,
  ...SellerCancelReason[],
];

/** Rule 3: the reasons that fit this order. */
export function sellerCancelReasonsFor(o: { fulfilmentType: string | null; paymentStatus: string }) {
  return SELLER_CANCEL_REASONS.filter(
    (r) =>
      (r.code !== "cant_deliver" || o.fulfilmentType === "DELIVERY") &&
      (r.code !== "not_paid" || o.paymentStatus !== "PAID"),
  );
}

function find(code: string | null | undefined) {
  return SELLER_CANCEL_REASONS.find((r) => r.code === code);
}

/** The seller's own label (board card); null for a missing or unknown code. */
export function sellerCancelReasonLabel(code: string | null | undefined): string | null {
  return find(code)?.label ?? null;
}

/** What the buyer reads (rule 5); null for "other", a missing or an unknown code. */
export function sellerCancelBuyerLabel(code: string | null | undefined): string | null {
  return find(code)?.buyerLabel ?? null;
}

export function cancelledBySeller(o: { fulfilmentStatus: string | null; cancelledBy: string | null }): boolean {
  return o.fulfilmentStatus === "CANCELLED" && o.cancelledBy === "seller";
}
