import { remainingByDropItem } from "@/lib/drops";
import { stockLeftByMenuItem, stockLeftByVariant } from "@/lib/inventory-server";
import { cartLineKey } from "@/lib/item-variants";
import { everydayMenuHiddenByDrop } from "@/lib/menu-orders";
import type { OrderableNow } from "@/lib/order-again";
import { prisma } from "@/lib/prisma";
import { STOREFRONT_MENU_ITEM_WHERE } from "@/lib/storefront-order";

const VARIANT_SELECT = { id: true, isAvailable: true, stockQty: true, stockCountedAt: true } as const;

type Variant = { id: string; isAvailable: boolean; stockQty: number | null; stockCountedAt: Date | null };

/**
 * What one store can take an order for right now (see lib/order-again.ts). Read
 * on page render only, the same facts the store page shows; the order routes
 * still check everything when the buyer places the order.
 */
export async function loadOrderableNow(vendorId: string, now: Date = new Date()): Promise<OrderableNow> {
  const [vendor, menuHidden] = await Promise.all([
    prisma.vendor.findFirst({
      where: { id: vendorId },
      select: {
        settings: { select: { acceptMenuOrders: true } },
        menuItems: {
          where: STOREFRONT_MENU_ITEM_WHERE,
          select: { id: true, stockQty: true, stockCountedAt: true, variants: { select: VARIANT_SELECT } },
        },
        drops: {
          where: {
            status: "OPEN",
            closesAt: { gt: now },
            OR: [{ opensAt: null }, { opensAt: { lte: now } }],
          },
          orderBy: { closesAt: "asc" },
          take: 10,
          select: {
            id: true,
            items: {
              select: { id: true, menuItemId: true, maxQty: true, menuItem: { select: { variants: { select: VARIANT_SELECT } } } },
            },
          },
        },
      },
    }),
    everydayMenuHiddenByDrop(prisma, vendorId, now),
  ]);
  if (!vendor) return { menu: new Set(), drops: [] };

  // Every size that is switched on, and its stock left when tracked (lib/item-variants.ts rule 4).
  const sizes = new Map<string, Variant>();
  for (const v of vendor.menuItems.flatMap((i) => i.variants)) sizes.set(v.id, v);
  for (const v of vendor.drops.flatMap((d) => d.items.flatMap((i) => i.menuItem.variants))) sizes.set(v.id, v);
  const offeredSizes = [...sizes.values()].filter((v) => v.isAvailable);
  const sizeLeft = await stockLeftByVariant(
    prisma,
    vendorId,
    offeredSizes.filter((v) => v.stockQty !== null),
    now,
  );
  /** The sizes of a product a buyer can order right now. */
  const sizesInStock = (variants: readonly Variant[]) =>
    variants.filter((v) => v.isAvailable && (sizeLeft.get(v.id) ?? 1) > 0);

  const drops = await Promise.all(
    vendor.drops.map(async (drop) => {
      // The drop's own caps and the products' stock (lib/inventory.ts rule 6).
      const remaining = await remainingByDropItem(prisma, vendorId, drop, now);
      const items = new Map<string, string>();
      for (const i of drop.items) {
        const r = remaining.get(i.id) ?? null;
        if (r !== null && r <= 0) continue;
        const variants = i.menuItem.variants;
        if (variants.length === 0) {
          items.set(i.menuItemId, i.id);
          continue;
        }
        // The drop's cap covers every size; each size also has its own stock (rule 7).
        for (const v of sizesInStock(variants)) items.set(cartLineKey(i.menuItemId, v.id), cartLineKey(i.id, v.id));
      }
      return { dropId: drop.id, items };
    }),
  );
  const menuOpen = (vendor.settings?.acceptMenuOrders ?? false) && !menuHidden;
  if (!menuOpen) return { menu: new Set(), drops };

  // A tracked product with nothing left can't be ordered from the menu (lib/inventory.ts rule 4).
  const plain = vendor.menuItems.filter((i) => i.variants.length === 0);
  const left = await stockLeftByMenuItem(prisma, vendorId, plain, now);
  const menu = new Set(plain.filter((i) => (left.get(i.id) ?? 1) > 0).map((i) => i.id));
  for (const item of vendor.menuItems) {
    for (const v of sizesInStock(item.variants)) menu.add(cartLineKey(item.id, v.id));
  }
  return { menu, drops };
}
