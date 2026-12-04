/**
 * Server half of the prep sheet by day (rules in lib/dispatch-day.ts): one
 * tenant-scoped read of the storefront orders handed over on an IST day, the
 * pre-orders behind them and the catalogue items they name. Read on render,
 * nothing written, no timer.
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

export type DispatchDay = {
  day: string;
  /** Every storefront order of the day, cancelled and lapsed ones included (the page filters). */
  orders: BoardOrder[];
  /** The pre-orders whose handover starts that day, soonest first. */
  drops: DispatchDayDrop[];
  products: DayProduct[];
  /** Whether menu orders are on now, so more of them may still come for a day not yet over. */
  acceptMenuOrders: boolean;
  /** The order list was cut at DISPATCH_DAY_MAX_ORDERS. */
  truncated: boolean;
};

export async function loadDispatchDay(vendorId: string, day: string, now: Date = new Date()): Promise<DispatchDay> {
  const { start, end } = istDayBounds(day);

  const [dropRows, rows, settings] = await Promise.all([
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
      take: DISPATCH_DAY_MAX_ORDERS,
      select: boardOrderSelect,
    }),
    prisma.vendorSettings.findUnique({ where: { vendorId }, select: { acceptMenuOrders: true } }),
  ]);

  const dropStarts = new Map(dropRows.map((d) => [d.id, d.fulfilmentStartsAt]));
  // The query and rule 1 say the same thing; the check keeps them from drifting apart.
  const orders = rows
    .filter((r) => dispatchDayOf(r, r.dropId ? dropStarts.get(r.dropId) : null) === day)
    .map((r) => toBoardOrder(r, now));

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
    day,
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
    acceptMenuOrders: settings?.acceptMenuOrders ?? false,
    truncated: rows.length === DISPATCH_DAY_MAX_ORDERS,
  };
}
