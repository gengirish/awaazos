/**
 * "Edit name and prices" for a store made at /try (docs/TRY_STORE.md, Phase 2c, PRD R12).
 * The visitor who made it changes the store name and the sample prices before keeping it.
 *
 * - The proof is the creator token, as for keeping: the `awz_try` cookie's tokens, hashed,
 *   must match the store's SelfServeDemo row while it is a live demo. Anything else is one
 *   answer, 404 `not_found`.
 * - The name gets the prompt's screen (checkTryStoreName): no contact details, no brand.
 *   The link (slug) never changes: it may already have been shared.
 * - A price is whole rupees in the model's range, stored as paise on the item and on its
 *   row in the open pre-order, so the store and the pre-order never disagree.
 * - One DemoAuditLog row ("try_edit", actor `try`), no payload: a report about a store
 *   can be checked against when it was changed. Readers count rows by action, so it is
 *   never taken for a store made.
 */
import { Prisma, type StallType } from "@prisma/client";

import { rupeesToPaise } from "@/lib/currency";
import { DemoStoreError, keepableTryStoreWhere } from "@/lib/demo-store";
import { prisma } from "@/lib/prisma";
import { checkTryStoreName, isTryPrice, TRY_ACTOR } from "@/lib/try-store";
import { REAL_PRICE } from "@/lib/sample-price";

export type EditableTryItem = { id: string; name: string; priceInPaise: number; preorder: boolean };

export type EditableTryStore = {
  id: string;
  slug: string;
  name: string;
  stallType: StallType;
  items: EditableTryItem[];
};

/** The items a buyer can see on a /try store: everyday ones first, then the pre-order's. */
const liveItems = (vendorId: string) =>
  ({ vendorId, archivedAt: null, isAvailable: true }) satisfies Prisma.MenuItemWhereInput;

/**
 * The /try store at `slug`, with its items and prices, if the viewer (their creator-token
 * hashes, lib/try-store-creator.ts) made it and it is still a live demo; else null.
 */
export async function findEditableTryStore(
  slug: string,
  creatorTokenHashes: readonly string[],
  now: Date = new Date(),
): Promise<EditableTryStore | null> {
  if (creatorTokenHashes.length === 0) return null;
  const vendor = await prisma.vendor.findFirst({
    where: keepableTryStoreWhere(slug, [...creatorTokenHashes], now),
    select: { id: true, slug: true, name: true, stallType: true },
  });
  if (!vendor) return null;
  const rows = await prisma.menuItem.findMany({
    where: liveItems(vendor.id),
    orderBy: [{ showOnline: "desc" }, { sortOrder: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      name: true,
      priceInPaise: true,
      dropItems: { where: { drop: { vendorId: vendor.id, status: "OPEN" } }, select: { id: true }, take: 1 },
    },
  });
  return {
    ...vendor,
    items: rows.map((r) => ({ id: r.id, name: r.name, priceInPaise: r.priceInPaise, preorder: r.dropItems.length > 0 })),
  };
}

export type TryStoreEdit = {
  slug: string;
  creatorTokenHashes: readonly string[];
  name: string;
  /** Whole rupees per item id; items left out keep their price. */
  prices: readonly { id: string; rupees: number }[];
};

/**
 * Saves the seller's name and prices. Throws DemoStoreError: 400 `name_required` |
 * `name_contact` | `name_brand` | `bad_price` | `unknown_item`, 404 `not_found`.
 */
export async function editTryStore(input: TryStoreEdit, now: Date = new Date()): Promise<{ slug: string }> {
  const checked = checkTryStoreName(input.name);
  if (!checked.ok) throw new DemoStoreError(400, checked.code);
  const prices = new Map<string, number>();
  for (const p of input.prices) {
    if (!isTryPrice(p.rupees) || prices.has(p.id)) throw new DemoStoreError(400, "bad_price");
    prices.set(p.id, p.rupees);
  }
  const hashes = [...input.creatorTokenHashes];
  if (hashes.length === 0) throw new DemoStoreError(404, "not_found");

  try {
    return await prisma.$transaction(async (tx) => {
      const vendor = await tx.vendor.findFirst({
        where: keepableTryStoreWhere(input.slug, hashes, now),
        select: { id: true, slug: true, name: true, demoExternalRef: true },
      });
      if (!vendor) throw new DemoStoreError(404, "not_found");

      const ids = [...prices.keys()];
      const items = ids.length
        ? await tx.menuItem.findMany({
            where: { ...liveItems(vendor.id), id: { in: ids } },
            select: { id: true, priceInPaise: true },
          })
        : [];
      if (items.length !== ids.length) throw new DemoStoreError(400, "unknown_item");

      if (checked.name !== vendor.name) {
        // `isDemo` in the where: a store kept a moment ago is not renamed (P2025 → 404).
        await tx.vendor.update({
          where: { id: vendor.id, isDemo: true },
          data: { name: checked.name, upiName: checked.name },
        });
      }
      for (const item of items) {
        const priceInPaise = rupeesToPaise(prices.get(item.id)!);
        if (priceInPaise === item.priceInPaise) continue;
        await tx.menuItem.update({ where: { id: item.id, vendorId: vendor.id }, data: { priceInPaise, ...REAL_PRICE } });
        await tx.dropItem.updateMany({
          where: { menuItemId: item.id, drop: { vendorId: vendor.id, status: "OPEN" } },
          data: { priceInPaise },
        });
      }
      await tx.demoAuditLog.create({
        data: { action: "try_edit", externalRef: vendor.demoExternalRef ?? vendor.slug, vendorId: vendor.id, actor: TRY_ACTOR },
      });
      return { slug: vendor.slug };
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      throw new DemoStoreError(404, "not_found");
    }
    throw err;
  }
}
