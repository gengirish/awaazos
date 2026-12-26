/**
 * The discount row's label on carts, bills and receipts. On its own, with no
 * imports, so the orders board, receipts and the buyer's order page can print it
 * without the pricing rules in lib/offers.ts (which re-exports it).
 */

/** Label for the discount row on carts, bills and receipts. */
export function discountLabel(offerName: string | null | undefined): string {
  const name = offerName?.trim();
  return name ? `Discount (${name})` : "Discount";
}
