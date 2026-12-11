/**
 * Which product an order line is, as the seller sees it on the orders board.
 * Pure and client-safe.
 *
 * A goods store can list many products under one name ("Anti tarnish chain
 * bracelet" twenty times at one price), so the line's name snapshot alone can't
 * tell the seller which piece to pack. The board therefore carries the product's
 * photos with each line, and the card opens them (`OrderItemSheet`).
 *
 * Rules:
 *   1. The photo shown first is the colour's own photo when the line names a
 *      size or colour that has one (lib/item-variants.ts rule 8, checked again
 *      with `variantPhoto`), else the item's cover.
 *   2. Photos, category and description are the catalogue's as they are now,
 *      not a snapshot of the moment of the order: the name and price on the
 *      line stay the snapshots (`OrderItem.name` / `priceInPaise`).
 *   3. A line whose item is gone (`menuItemId` null) has no product; the card
 *      shows its name only. An archived item keeps its row, so its photo stays.
 *   4. Staff only. Item photos are public on the store already; nothing here is
 *      buyer data.
 */

import { photoUrls } from "@/lib/item-photos";
import { variantPhoto } from "@/lib/item-variants";

export type OrderLineProduct = {
  /** The photo to show first (rule 1); null = the product has no photo. */
  photoUrl: string | null;
  /** Every photo of the product, cover first. */
  photos: string[];
  emoji: string | null;
  category: string | null;
  description: string | null;
  /** The size or colour's current label; null when the line names none. */
  sizeLabel: string | null;
};

export type OrderLineProductRow = {
  imageUrl: string | null;
  emoji: string | null;
  category: string | null;
  description: string | null;
  images: readonly { url: string }[];
};

export function orderLineProduct(
  item: OrderLineProductRow | null | undefined,
  variant: { label: string; imageUrl: string | null } | null | undefined,
): OrderLineProduct | null {
  if (!item) return null;
  const photos = photoUrls(item.imageUrl, item.images.map((i) => i.url));
  const own = variant ? variantPhoto(variant.imageUrl, photos) : null;
  return {
    photoUrl: own ?? photos[0] ?? null,
    photos,
    emoji: item.emoji,
    category: item.category?.trim() || null,
    description: item.description?.trim() || null,
    sizeLabel: variant?.label ?? null,
  };
}

/**
 * A small copy of a photo from Next's image optimizer: the URL `next/image`
 * builds (`/_next/image`, default loader), for a plain `<img>` where loading the
 * `next/image` component would weigh on the board's first load. Uploads can be
 * 4 MB, so a thumbnail never points at the original. `width` must be one of
 * Next's image sizes.
 */
export function photoThumbUrl(src: string, width: 48 | 96 | 128 = 96): string {
  return `/_next/image?url=${encodeURIComponent(src)}&w=${width}&q=75`;
}
