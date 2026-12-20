/**
 * Sample prices (`MenuItem.priceIsSample`): a price nobody from the store wrote. A store-builder
 * draft item with an assumed price (`DraftItem.priceAssumed`) and every /try suggestion start as
 * one; the store page marks them "Sample price".
 *
 * Rule: any write of a real price clears it, in the same update. Spread `REAL_PRICE` into the
 * `data` of every menu item update that sets `priceInPaise` or its sizes' prices
 * (app/api/menu/[id], app/api/menu/bulk, app/api/menu/[id]/variants, lib/try-store-edit-server.ts).
 */
export const REAL_PRICE = { priceIsSample: false } as const;

/** The store page's one-line notice, or null when no shown item has a sample price. */
export function samplePriceNotice(items: readonly { priceIsSample: boolean }[]): string | null {
  const samples = items.filter((i) => i.priceIsSample).length;
  if (samples === 0) return null;
  return samples === items.length
    ? "Prices here are samples, not the seller's own."
    : "Prices marked “Sample price” are placeholders, not the seller's own.";
}
