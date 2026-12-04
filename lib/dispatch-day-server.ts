/**
 * Server half of the prep sheet by day (rules in lib/dispatch-day.ts): one
 * tenant-scoped read of the storefront orders handed over on an IST day (or a
 * range of days, for the order export), the pre-orders behind them and the
 * catalogue items they name. Read on render or download, nothing written, no timer.
 */

import type { FulfilmentMode } from "@prisma/client";

import type { BoardOrder } from "@/lib/drops-board";
import { boardOrderSelect, toBoardOrder } from "@/lib/drops-board-server";
import { effectiveDropStatus, type EffectiveDropStatus } from "@/lib/drops";
import { dispatchDayOf, istDayBounds, type DayProduct } from "@/lib/dispatch-day";
import { prisma } from "@/lib/prisma";

/** More than any home seller hands over in a day; the page says so if it is ever reached. */
export const DISPATCH_DAY_MAX_ORDERS = 500;

export type DispatchDayDrop = {
  id: string;
  title: string;
  effectiveStatus: EffectiveDropStatus;
  closesAt: string;
  fulfilmentMode: FulfilmentMode;
  fulfilmentStartsAt: string;
  fulfilmentEndsAt: string;
  pickupNote: string | null;
};

/** One day's order, with the day it is handed over on (rule 1 of lib/dispatch-day.ts). */
export type DispatchOrder = BoardOrder & { dispatchDay: string };

export type DispatchRange = {
  /** Every storefront order handed over in the range, cancelled and lapsed ones included, oldest first. */
  orders: DispatchOrder[];
  /** The pre-orders whose handover starts in the range, soonest first. */
  drops: DispatchDayDrop[];
  products: DayProduct[];
  /** The order list was cut at `maxOrders`. */
  truncated: boolean;
};

export type DispatchDay = Omit<DispatchRange, "orders"> & {
  day: string;
  /** Every storefront order of the day, cancelled and lapsed ones included (the page filters). */
  orders: BoardOrder[];
  /** Whether menu orders are on now, so more of them may still come for a day not yet over. */
  acceptMenuOrders: boolean;
};

/**
 * The storefront orders handed over on the IST days `fromDay` to `toDay`
 * (inclusive, `YYYY-MM-DD`), the pre-orders behind them and the items they name.
 * The prep sheet reads one day; the order export reads a range, so the file and
 * the sheet agree.
 */
export async function loadDispatchRange(
  vendorId: string,
  fromDay: string,
  toDay: string,
  { now = new Date(), maxOrders = DISPATCH_DAY_MAX_ORDERS }: { now?: Date; maxOrders?: number } = {},
): Promise<DispatchRange> {
  const start = istDayBounds(fromDay).start;
  const end = istDayBounds(toDay).end;

  const [dropRows, rows] = await Promise.all([
    prisma.drop.findMany({
      where: { vendorId, status: { not: "DRAFT" }, fulfilmentStartsAt: { gte: start, lt: end } },
      orderBy: [{ fulfilmentStartsAt: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        title: true,
        status: true,
        opensAt: true,
        closesAt: true,
        fulfilmentMode: true,
        fulfilmentStartsAt: true,
        fulfilmentEndsAt: true,
        pickupNote: true,
      },
    }),
    prisma.transaction.findMany({
      where: {
        vendorId,
        source: "STOREFRONT",
        archivedAt: null,
        OR: [
          { drop: { vendorId, status: { not: "DRAFT" }, fulfilmentStartsAt: { gte: start, lt: end } } },
          { dropId: null, fulfilAt: { gte: start, lt: end } },
          { dropId: null, fulfilAt: null, createdAt: { gte: start, lt: end } },
        ],
      },
      orderBy: { createdAt: "asc" },
      take: maxOrders,
      select: boardOrderSelect,
    }),
  ]);

  const dropStarts = new Map(dropRows.map((d) => [d.id, d.fulfilmentStartsAt]));
  // The query and rule 1 say the same thing; the check keeps them from drifting apart.
  const orders: DispatchOrder[] = [];
  for (const r of rows) {
    const dispatchDay = dispatchDayOf(r, r.dropId ? dropStarts.get(r.dropId) : null);
    if (dispatchDay < fromDay || dispatchDay > toDay) continue;
    orders.push({ ...toBoardOrder(r, now), dispatchDay });
  }

  const itemIds = Array.from(
    new Set(orders.flatMap((o) => o.items.flatMap((i) => (i.menuItemId ? [i.menuItemId] : [])))),
  );
  const items =
    itemIds.length === 0
      ? []
      : await prisma.menuItem.findMany({
          where: { vendorId, id: { in: itemIds } },
          select: {
            id: true,
            name: true,
            emoji: true,
            category: true,
            sortOrder: true,
            variants: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }], select: { id: true, label: true } },
          },
        });

  return {
    orders,
    drops: dropRows.map((d) => ({
      id: d.id,
      title: d.title,
      effectiveStatus: effectiveDropStatus(d, now),
      closesAt: d.closesAt.toISOString(),
      fulfilmentMode: d.fulfilmentMode,
      fulfilmentStartsAt: d.fulfilmentStartsAt.toISOString(),
      fulfilmentEndsAt: d.fulfilmentEndsAt.toISOString(),
      pickupNote: d.pickupNote,
    })),
    products: items.map((i) => ({
      id: i.id,
      name: i.name,
      emoji: i.emoji,
      category: i.category,
      sortOrder: i.sortOrder,
      sizes: i.variants,
    })),
    truncated: rows.length === maxOrders,
  };
}

export async function loadDispatchDay(vendorId: string, day: string, now: Date = new Date()): Promise<DispatchDay> {
  const [range, settings] = await Promise.all([
    loadDispatchRange(vendorId, day, day, { now }),
    prisma.vendorSettings.findUnique({ where: { vendorId }, select: { acceptMenuOrders: true } }),
  ]);
  return { ...range, day, acceptMenuOrders: settings?.acceptMenuOrders ?? false };
}
