/**
 * Database side of inventory (rules in lib/inventory.ts). Server only.
 */

import { Prisma, type PrismaClient } from "@prisma/client";

import { stockHoldingOrderWhere } from "@/lib/drops";
import { stockLeft } from "@/lib/inventory";

type Db = PrismaClient | Prisma.TransactionClient;

export type TrackedItem = { id: string; stockQty: number | null; stockCountedAt: Date | null };

/** Transactions whose lines take stock (lib/inventory.ts rule 3). */
export function stockTakingTxWhere(vendorId: string, now: Date): Prisma.TransactionWhereInput {
  return {
    vendorId,
    isSample: false,
    OR: [{ source: { not: "STOREFRONT" } }, { AND: [{ source: "STOREFRONT" }, stockHoldingOrderWhere(now)] }],
  };
}

/**
 * Storefront orders that may have been set aside at some count between
 * `earliest` and `latest` (lib/inventory.ts rule 2b): placed by `latest`, still
 * holding stock, and not handed over by `earliest`. A superset: each line is
 * then checked against its own item's count with `setAsideAtCount`.
 */
function setAsideCandidatesWhere(
  vendorId: string,
  now: Date,
  earliest: Date,
  latest: Date,
): Prisma.TransactionWhereInput {
  return {
    vendorId,
    isSample: false,
    source: "STOREFRONT",
    createdAt: { lte: latest },
    AND: [
      stockHoldingOrderWhere(now),
      { OR: [{ fulfilmentStatus: { not: "DELIVERED" } }, { deliveredAt: { gt: earliest } }] },
    ],
  };
}

type SetAsideTx = { createdAt: Date; fulfilmentStatus: string | null; deliveredAt: Date | null };

/**
 * Was this order placed by `countedAt` and not handed over by then (rule 2b)?
 * Its pieces were on the shelf when the seller counted, so the count includes
 * them, but they are promised. A DELIVERED order without `deliveredAt` predates
 * the stamp and is treated as handed over long ago. Mirrors the SQL Prisma
 * writes for `{ fulfilmentStatus: { not: "DELIVERED" } }`, a plain `<>`, so a
 * NULL status is not "not delivered" (it counts only through `deliveredAt`).
 */
export function setAsideAtCount(tx: SetAsideTx, countedAt: Date): boolean {
  if (tx.createdAt.getTime() > countedAt.getTime()) return false;
  const notDelivered = tx.fulfilmentStatus !== null && tx.fulfilmentStatus !== "DELIVERED";
  return notDelivered || (tx.deliveredAt !== null && tx.deliveredAt.getTime() > countedAt.getTime());
}

/** What a stock count belongs to: a product, or one variant of it (lib/item-variants.ts rule 4). */
type StockKey = "menuItemId" | "variantId";

type HeldRow = Partial<Record<StockKey, string | null>> & { _sum: { qty: number | null } };

/** Units per `key` in the matching OrderItems. */
async function sumQtyBy(db: Db, key: StockKey, where: Prisma.OrderItemWhereInput): Promise<Map<string, number>> {
  // One grouped query; the cast is only because `by` is a union here.
  const rows = (await db.orderItem.groupBy({ by: [key], where, _sum: { qty: true } } as never)) as unknown as HeldRow[];
  const out = new Map<string, number>();
  for (const r of rows) {
    const id = r[key];
    if (id) out.set(id, r._sum.qty ?? 0);
  }
  return out;
}

async function stockLeftBy(
  db: Db,
  vendorId: string,
  key: StockKey,
  items: TrackedItem[],
  now: Date,
): Promise<Map<string, number>> {
  const tracked = items.filter((i) => i.stockQty !== null);
  const out = new Map<string, number>();
  if (tracked.length === 0) return out;

  const held = await heldQtyBy(db, vendorId, key, tracked, now);
  for (const i of tracked) out.set(i.id, stockLeft(i.stockQty, held.get(i.id) ?? 0) as number);
  return out;
}

/**
 * Units each tracked item has given up since its count (rules 2 and 2b), in at
 * most four statements whatever the number of items. Every item has its own
 * `stockCountedAt`, so the cut-offs are applied here, per line, and never as one
 * OR branch per item: 200 counted items once made a 400-branch statement that
 * ran Neon out of memory planning it (20/12/2026).
 *
 * 1. Never counted: every stock-taking line, summed in the database.
 * 2. After the latest count: every line counts for every item, summed in the database.
 * 3. Between the earliest and latest count: lines fetched, each kept if it is
 *    after its own item's count.
 * 4. Set aside at the count (2b): candidate lines fetched, each checked with
 *    `setAsideAtCount` against its own item's count.
 *
 * Run one after another: `db` may be the order path's transaction.
 */
async function heldQtyBy(
  db: Db,
  vendorId: string,
  key: StockKey,
  tracked: TrackedItem[],
  now: Date,
): Promise<Map<string, number>> {
  const held = new Map<string, number>();
  const add = (id: string, qty: number) => held.set(id, (held.get(id) ?? 0) + qty);
  const txWhere = stockTakingTxWhere(vendorId, now);

  const uncounted = tracked.filter((i) => !i.stockCountedAt).map((i) => i.id);
  if (uncounted.length > 0) {
    const sums = await sumQtyBy(db, key, { [key]: { in: uncounted }, transaction: txWhere });
    for (const [id, qty] of sums) add(id, qty);
  }

  const countedAt = new Map<string, Date>();
  for (const i of tracked) if (i.stockCountedAt) countedAt.set(i.id, i.stockCountedAt);
  if (countedAt.size === 0) return held;

  const ids = [...countedAt.keys()];
  const times = [...countedAt.values()].map((d) => d.getTime());
  const earliest = new Date(Math.min(...times));
  const latest = new Date(Math.max(...times));

  const after = await sumQtyBy(db, key, {
    [key]: { in: ids },
    transaction: { AND: [txWhere, { createdAt: { gt: latest } }] },
  });
  for (const [id, qty] of after) add(id, qty);

  if (earliest < latest) {
    const between = await lineRows(db, key, {
      [key]: { in: ids },
      transaction: { AND: [txWhere, { createdAt: { gt: earliest, lte: latest } }] },
    });
    for (const line of between) {
      const at = countedAt.get(line.id);
      if (at && line.tx.createdAt.getTime() > at.getTime()) add(line.id, line.qty);
    }
  }

  const setAside = await lineRows(db, key, {
    [key]: { in: ids },
    transaction: setAsideCandidatesWhere(vendorId, now, earliest, latest),
  });
  for (const line of setAside) {
    const at = countedAt.get(line.id);
    if (at && setAsideAtCount(line.tx, at)) add(line.id, line.qty);
  }
  return held;
}

type Line = { id: string; qty: number; tx: SetAsideTx };

/** The matching OrderItems, with what the per-item cut-offs need from their order. */
async function lineRows(db: Db, key: StockKey, where: Prisma.OrderItemWhereInput): Promise<Line[]> {
  const rows = await db.orderItem.findMany({
    where,
    select: {
      menuItemId: true,
      variantId: true,
      qty: true,
      transaction: { select: { createdAt: true, fulfilmentStatus: true, deliveredAt: true } },
    },
  });
  const out: Line[] = [];
  for (const r of rows) {
    const id = r[key];
    if (id) out.push({ id, qty: r.qty, tx: r.transaction });
  }
  return out;
}

async function stockSetAsideBy(
  db: Db,
  vendorId: string,
  key: StockKey,
  items: TrackedItem[],
  now: Date,
): Promise<Map<string, number>> {
  const ids = items.filter((i) => i.stockQty !== null).map((i) => i.id);
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const held = await sumQtyBy(db, key, {
    [key]: { in: ids },
    transaction: {
      vendorId,
      isSample: false,
      source: "STOREFRONT",
      AND: [stockHoldingOrderWhere(now), { fulfilmentStatus: { not: "DELIVERED" } }],
    },
  });
  for (const id of ids) out.set(id, held.get(id) ?? 0);
  return out;
}

/**
 * menuItemId → units left, for the tracked items among `items` only
 * (untracked ids are absent). One grouped query, whatever the count.
 */
export function stockLeftByMenuItem(
  db: Db,
  vendorId: string,
  items: TrackedItem[],
  now: Date = new Date(),
): Promise<Map<string, number>> {
  return stockLeftBy(db, vendorId, "menuItemId", items, now);
}

/** variantId → units left, for the tracked variants among `variants` (lib/item-variants.ts rule 4). */
export function stockLeftByVariant(
  db: Db,
  vendorId: string,
  variants: TrackedItem[],
  now: Date = new Date(),
): Promise<Map<string, number>> {
  return stockLeftBy(db, vendorId, "variantId", variants, now);
}

/**
 * menuItemId → units set aside right now: storefront orders that hold stock and
 * are not handed over yet, so their pieces are still on the shelf (rule 2b).
 * On shelf = left + set aside; "Set count" starts from that, so saving the
 * same shelf twice changes nothing. Tracked items only (others are absent).
 */
export function stockSetAsideByMenuItem(
  db: Db,
  vendorId: string,
  items: TrackedItem[],
  now: Date = new Date(),
): Promise<Map<string, number>> {
  return stockSetAsideBy(db, vendorId, "menuItemId", items, now);
}

/** variantId → units set aside right now (as `stockSetAsideByMenuItem`). */
export function stockSetAsideByVariant(
  db: Db,
  vendorId: string,
  variants: TrackedItem[],
  now: Date = new Date(),
): Promise<Map<string, number>> {
  return stockSetAsideBy(db, vendorId, "variantId", variants, now);
}

/**
 * Lock this vendor's tracked MenuItem rows among `ids` (rule 4), in id order so
 * two orders never deadlock, and return their stock fields. Call inside the
 * order's `$transaction` before reading stock left.
 */
export async function lockTrackedMenuItems(
  tx: Prisma.TransactionClient,
  vendorId: string,
  ids: string[],
): Promise<TrackedItem[]> {
  const unique = Array.from(new Set(ids)).sort();
  if (unique.length === 0) return [];
  return tx.$queryRaw<TrackedItem[]>`
    SELECT id, "stockQty", "stockCountedAt" FROM menu_items
    WHERE "vendorId" = ${vendorId} AND id IN (${Prisma.join(unique)}) AND "stockQty" IS NOT NULL
    ORDER BY id FOR UPDATE`;
}

/** Record a new count: sets `stockQty` and moves `stockCountedAt` to now. Compound scope. */
export async function recordStockCount(
  db: Db,
  vendorId: string,
  menuItemId: string,
  stockQty: number | null,
  now: Date = new Date(),
) {
  return db.menuItem.updateMany({
    where: { id: menuItemId, vendorId },
    data: { stockQty, stockCountedAt: stockQty === null ? null : now },
  });
}

/**
 * Move a tracked item's count by `delta` ("+5 received", "−1 damaged") without
 * moving `stockCountedAt` (rule 2a), so orders taken since the count keep
 * counting and a lapsed hold or a cancel still gives its stock back. Compound
 * scope; only tracked rows change.
 */
export async function recordStockAdjust(db: Db, vendorId: string, menuItemId: string, delta: number) {
  return db.menuItem.updateMany({
    where: { id: menuItemId, vendorId, stockQty: { not: null } },
    data: { stockQty: { increment: delta } },
  });
}

/**
 * Lock this vendor's tracked variant rows among `ids`, in id order, and return
 * their stock fields (lib/item-variants.ts rule 4). Take item locks first, then
 * these, so two orders always lock in the same order.
 */
export async function lockTrackedVariants(
  tx: Prisma.TransactionClient,
  vendorId: string,
  ids: string[],
): Promise<TrackedItem[]> {
  const unique = Array.from(new Set(ids)).sort();
  if (unique.length === 0) return [];
  return tx.$queryRaw<TrackedItem[]>`
    SELECT id, "stockQty", "stockCountedAt" FROM item_variants
    WHERE "vendorId" = ${vendorId} AND id IN (${Prisma.join(unique)}) AND "stockQty" IS NOT NULL
    ORDER BY id FOR UPDATE`;
}

/** `recordStockCount` for one variant. Compound scope (vendor and item). */
export async function recordVariantStockCount(
  db: Db,
  vendorId: string,
  menuItemId: string,
  variantId: string,
  stockQty: number | null,
  now: Date = new Date(),
) {
  return db.itemVariant.updateMany({
    where: { id: variantId, menuItemId, vendorId },
    data: { stockQty, stockCountedAt: stockQty === null ? null : now },
  });
}

/** `recordStockAdjust` for one variant (rule 2a): the count moves, its time doesn't. */
export async function recordVariantStockAdjust(
  db: Db,
  vendorId: string,
  menuItemId: string,
  variantId: string,
  delta: number,
) {
  return db.itemVariant.updateMany({
    where: { id: variantId, menuItemId, vendorId, stockQty: { not: null } },
    data: { stockQty: { increment: delta } },
  });
}
