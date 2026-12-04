/**
 * Prep sheet by day: which storefront orders are handed over on one IST
 * calendar day, and what that adds up to per product. Pure and client-safe
 * (no Prisma, no `node:*`); the query is lib/dispatch-day-server.ts. Plan:
 * docs/ORDER_EXPORT_AND_DISPATCH_PLAN.md.
 *
 * Rules:
 *
 * 1. An order's dispatch day is an IST calendar day:
 *    - a pre-order's order: the day its drop's handover window starts
 *      (`fulfilmentStartsAt`; a window past midnight counts on its first day);
 *    - a menu order with a slot: the day of `fulfilAt`;
 *    - a menu order with no time chosen ("as soon as ready"): the day it was placed.
 *    Counter sales are never on it: they are handed over on the spot.
 * 2. The orders that count are the prep sheet's own (`ordersToPack`): holding
 *    stock and not cancelled. A lapsed unpaid UPI order drops out by itself,
 *    with no write and no timer, so one pre-order's figures here match its own
 *    prep sheet and the board's "To cook".
 * 3. One row per catalogue item (`OrderItem.menuItemId`), whatever it was
 *    ordered through: the same item in a pre-order and as a menu order adds up
 *    to one row. Sizes split the row as on the prep sheet; free gifts count and
 *    are shown apart. A line whose item no longer exists groups by its snapshot name.
 * 4. Rows follow the store's menu order (category A–Z with blanks last, then
 *    `sortOrder`, as on `/menu`); lines with no item come last. Under each row, one recipient per
 *    order (two bills are two parcels): pickups first, then deliveries by area,
 *    first come first within each.
 */

import { PREP_NO_SIZE_LABEL, type PrepSize } from "@/lib/drops-board";
import type { OrderDisplayState } from "@/lib/drops";
import { istToUtc, utcToIstParts } from "@/lib/drops-time";

const DAY_MS = 24 * 60 * 60 * 1000;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** A `YYYY-MM-DD` that is a real calendar day, else null. */
export function parseDispatchDay(value: string | null | undefined): string | null {
  if (!value || !YMD.test(value)) return null;
  try {
    istToUtc(value, "00:00");
    return value;
  } catch {
    return null;
  }
}

/** The IST calendar day an instant falls on, `YYYY-MM-DD`. */
export function istDayOf(d: Date): string {
  return utcToIstParts(d).ymd;
}

/** `[00:00 IST that day, 00:00 IST the next day)` as UTC instants. */
export function istDayBounds(day: string): { start: Date; end: Date } {
  const start = istToUtc(day, "00:00");
  return { start, end: new Date(start.getTime() + DAY_MS) };
}

/** The calendar day `n` days after `day` (negative goes back). */
export function shiftDay(day: string, n: number): string {
  return istDayOf(new Date(istToUtc(day, "12:00").getTime() + n * DAY_MS));
}

/** Rule 1. `dropStartsAt` is the order's drop's `fulfilmentStartsAt`, for a pre-order's order. */
export function dispatchDayOf(
  order: { dropId: string | null; fulfilAt?: string | Date | null; createdAt: string | Date },
  dropStartsAt?: string | Date | null,
): string {
  if (order.dropId && dropStartsAt) return istDayOf(new Date(dropStartsAt));
  if (order.fulfilAt) return istDayOf(new Date(order.fulfilAt));
  return istDayOf(new Date(order.createdAt));
}

/** A catalogue item as the day sheet names and orders it. */
export type DayProduct = {
  id: string;
  name: string;
  emoji: string | null;
  category: string | null;
  sortOrder: number;
  /** Its sizes or colours in the seller's order; empty = none. */
  sizes: { id: string; label: string }[];
};

type DayOrderLine = {
  menuItemId?: string | null;
  variantId?: string | null;
  name: string;
  qty: number;
  isGift?: boolean;
};

/** What the grouping reads of an order; the full order comes back on each recipient. */
export type DayOrderInput = {
  id: string;
  createdAt: string;
  holdsStock: boolean;
  displayState: OrderDisplayState;
  fulfilmentType: "PICKUP" | "DELIVERY" | null;
  deliveryLocality?: string | null;
  items: DayOrderLine[];
};

export type DayRecipient<O> = {
  order: O;
  qty: number;
  free: number;
  /** For an item with sizes: this order's units of each, in the seller's order; else []. */
  sizes: PrepSize[];
};

export type DayProductRow<O> = {
  /** The menu item id, or `name:<snapshot>` for a line whose item is gone. */
  key: string;
  name: string;
  emoji: string | null;
  qty: number;
  free: number;
  sizes: PrepSize[];
  recipients: DayRecipient<O>[];
};

type Tally = { qty: number; free: number; bySize: Map<string | null, number> };

function emptyTally(): Tally {
  return { qty: 0, free: 0, bySize: new Map() };
}

function addLine(t: Tally, line: DayOrderLine): void {
  t.qty += line.qty;
  if (line.isGift) t.free += line.qty;
  const v = line.variantId ?? null;
  t.bySize.set(v, (t.bySize.get(v) ?? 0) + line.qty);
}

/** Units per size, in the product's own order; units naming no known size last. */
function sizesOf(t: Tally, product: DayProduct | undefined): PrepSize[] {
  if (!product || product.sizes.length === 0) return [];
  const out: PrepSize[] = [];
  let named = 0;
  for (const s of product.sizes) {
    const n = t.bySize.get(s.id) ?? 0;
    named += n;
    if (n > 0) out.push({ variantId: s.id, label: s.label, qty: n });
  }
  if (t.qty - named > 0) out.push({ variantId: null, label: PREP_NO_SIZE_LABEL, qty: t.qty - named });
  return out;
}

function lineKey(line: DayOrderLine): string {
  return line.menuItemId ? line.menuItemId : `name:${line.name}`;
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b, "en", { sensitivity: "base" });
}

/** Rule 4: pickups, then deliveries by area (no area last), first come first. */
function compareRecipients(a: DayOrderInput, b: DayOrderInput): number {
  const pa = a.fulfilmentType === "PICKUP" ? 0 : 1;
  const pb = b.fulfilmentType === "PICKUP" ? 0 : 1;
  if (pa !== pb) return pa - pb;
  if (pa === 1) {
    const la = a.deliveryLocality?.trim() ?? "";
    const lb = b.deliveryLocality?.trim() ?? "";
    if (la !== lb) {
      if (!la) return 1;
      if (!lb) return -1;
      const c = compareText(la, lb);
      if (c !== 0) return c;
    }
  }
  return a.createdAt.localeCompare(b.createdAt);
}

/** Rules 2–4: one row per product with its total and who gets it. */
export function dayProducts<O extends DayOrderInput>(
  orders: readonly O[],
  products: readonly DayProduct[],
): DayProductRow<O>[] {
  const byId = new Map(products.map((p) => [p.id, p]));
  const totals = new Map<string, Tally>();
  const perOrder = new Map<string, Map<string, Tally>>();
  const snapshotName = new Map<string, string>();

  const counted = orders
    .filter((o) => o.holdsStock && o.displayState !== "CANCELLED")
    .slice()
    .sort(compareRecipients);

  for (const o of counted) {
    for (const line of o.items) {
      if (line.qty <= 0) continue;
      const key = lineKey(line);
      if (!snapshotName.has(key)) snapshotName.set(key, line.name);
      const total = totals.get(key) ?? emptyTally();
      addLine(total, line);
      totals.set(key, total);
      const orderTallies = perOrder.get(key) ?? new Map<string, Tally>();
      const mine = orderTallies.get(o.id) ?? emptyTally();
      addLine(mine, line);
      orderTallies.set(o.id, mine);
      perOrder.set(key, orderTallies);
    }
  }

  const rows: DayProductRow<O>[] = [];
  for (const [key, total] of totals) {
    const product = byId.get(key);
    const orderTallies = perOrder.get(key)!;
    rows.push({
      key,
      name: product?.name ?? snapshotName.get(key) ?? "",
      emoji: product?.emoji ?? null,
      qty: total.qty,
      free: total.free,
      sizes: sizesOf(total, product),
      // `counted` is already in recipient order, and a Map keeps insertion order.
      recipients: counted.flatMap((o) => {
        const t = orderTallies.get(o.id);
        return t ? [{ order: o, qty: t.qty, free: t.free, sizes: sizesOf(t, product) }] : [];
      }),
    });
  }

  return rows.sort((a, b) => {
    const pa = byId.get(a.key);
    const pb = byId.get(b.key);
    if (!pa || !pb) return pa ? -1 : pb ? 1 : compareText(a.name, b.name);
    // `/menu` orders by category with blanks last (Postgres sorts nulls last).
    const ca = pa.category?.trim() || null;
    const cb = pb.category?.trim() || null;
    if (ca !== cb) {
      if (!ca) return 1;
      if (!cb) return -1;
      const c = compareText(ca, cb);
      if (c !== 0) return c;
    }
    if (pa.sortOrder !== pb.sortOrder) return pa.sortOrder - pb.sortOrder;
    return compareText(pa.name, pb.name);
  });
}

/** "M: 1, L: 2", for one recipient's sizes (unlike the totals' "M 1 · L 2"). */
export function recipientSizesText(sizes: readonly PrepSize[]): string {
  return sizes.map((s) => `${s.label}: ${s.qty}`).join(", ");
}
