/**
 * Order export: the storefront orders handed over on a range of days as one
 * CSV for Excel or Google Sheets. Pure and client-safe; the rows come from
 * `loadDispatchRange` (lib/dispatch-day-server.ts), the same loader as the
 * prep sheet, so the file and the printed sheet agree. Plan:
 * docs/ORDER_EXPORT_AND_DISPATCH_PLAN.md, step 2.
 *
 * Rules:
 *
 * 1. Same orders as the prep sheet (`ordersToPack`: holding stock, not
 *    cancelled), by dispatch day (rule 1 of lib/dispatch-day.ts), first come
 *    first within a day.
 * 2. One row per item line. Order-level amounts (Order total, To collect) sit on
 *    an order's first row only, so summing the column gives the right figure;
 *    order-level text (bill, customer, payment) repeats on every row so a filter
 *    keeps whole orders.
 * 3. Buyer details follow CLAUDE.md's PII rule: the phone is last 4 only, no
 *    address (the area is kept, to group deliveries), no notes, no UPI reference.
 *    Full details stay on screen and on the printed sheet.
 * 4. Money is rupees from integer paise as a plain number; dates are
 *    DD/MM/YYYY IST; text is formula-guarded (lib/csv.ts). UTF-8 with a BOM, CRLF.
 * 5. The columns are `ORDER_EXPORT_COLUMNS` and nothing else. When a seller's own
 *    sheet arrives, match it here (header text, order, empty hand-filled columns);
 *    the unit test pins the header row.
 */

import type { OrderDisplayState } from "@/lib/drops";
import { csvFileForExcel, csvRupees, csvText } from "@/lib/csv";
import { istDayBounds } from "@/lib/dispatch-day";
import { formatIstDate, formatIstTime, formatIstTimeRange } from "@/lib/drops-time";
import { lastFourDigits } from "@/lib/phone";

/** The most days one file covers. */
export const ORDER_EXPORT_MAX_DAYS = 31;

/** What the export reads of an order (a `DispatchOrder` fits). */
export type ExportOrder = {
  dispatchDay: string;
  billNumber: string;
  createdAt: string;
  dropId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  fulfilmentType: "PICKUP" | "DELIVERY" | null;
  deliveryLocality?: string | null;
  fulfilAt?: string | null;
  fulfilUntil?: string | null;
  paymentMethod: string;
  paymentStatus: string;
  totalPaise: number;
  advancePaidPaise?: number;
  holdsStock: boolean;
  displayState: OrderDisplayState;
  items: { name: string; qty: number; priceInPaise: number; totalPaise: number; isGift?: boolean }[];
};

export type ExportDrop = { id: string; title: string; fulfilmentStartsAt: string; fulfilmentEndsAt: string };

export type ExportRow = {
  order: ExportOrder;
  line: ExportOrder["items"][number];
  /** The order's first row: it carries the order-level amounts. */
  first: boolean;
  /** The pre-order's title, or the store's word for a menu order. */
  source: string;
  /** The handover window or slot, "5–7 pm"; "" when none was chosen. */
  when: string;
};

type Column = { header: string; value: (r: ExportRow) => string };

/** Still owed on the order: 0 once paid; the balance after an advance. */
function toCollectPaise(o: ExportOrder): number {
  if (o.paymentStatus === "PAID") return 0;
  const advance = o.advancePaidPaise ?? 0;
  return advance > 0 ? Math.max(0, o.totalPaise - advance) : o.totalPaise;
}

function paymentText(o: ExportOrder): string {
  if (o.paymentStatus === "PAID") return "Paid";
  if (o.paymentMethod === "CASH") return "Cash to collect";
  return "Not paid yet";
}

function maskedPhone(phone: string | null): string {
  return phone ? `XXXXXX${lastFourDigits(phone)}` : "";
}

/** Rule 5: the file's columns, in order. */
export const ORDER_EXPORT_COLUMNS: readonly Column[] = [
  { header: "Dispatch date", value: (r) => formatIstDate(istDayBounds(r.order.dispatchDay).start) },
  { header: "Time", value: (r) => csvText(r.when) },
  { header: "Bill no.", value: (r) => csvText(r.order.billNumber) },
  { header: "Ordered on", value: (r) => formatIstDate(new Date(r.order.createdAt)) },
  { header: "From", value: (r) => csvText(r.source) },
  { header: "Customer", value: (r) => csvText(r.order.customerName ?? "") },
  { header: "Phone (last 4)", value: (r) => maskedPhone(r.order.customerPhone) },
  {
    header: "Pickup or delivery",
    value: (r) => (r.order.fulfilmentType === "PICKUP" ? "Pickup" : r.order.fulfilmentType === "DELIVERY" ? "Delivery" : ""),
  },
  { header: "Area", value: (r) => csvText(r.order.deliveryLocality?.trim() ?? "") },
  { header: "Item", value: (r) => csvText(r.line.name) },
  { header: "Qty", value: (r) => String(r.line.qty) },
  { header: "Free gift", value: (r) => (r.line.isGift ? "Yes" : "") },
  { header: "Price each", value: (r) => csvRupees(r.line.priceInPaise) },
  { header: "Line total", value: (r) => csvRupees(r.line.totalPaise) },
  { header: "Order total", value: (r) => (r.first ? csvRupees(r.order.totalPaise) : "") },
  { header: "Payment", value: (r) => paymentText(r.order) },
  {
    header: "To collect",
    value: (r) => {
      if (!r.first) return "";
      const due = toCollectPaise(r.order);
      return due > 0 ? csvRupees(due) : "";
    },
  },
  // Filled in by hand after printing.
  { header: "Packed", value: () => "" },
];

/** The handover window or slot of an order. */
function whenOf(o: ExportOrder, drop: ExportDrop | undefined): string {
  if (o.dropId && drop) return formatIstTimeRange(new Date(drop.fulfilmentStartsAt), new Date(drop.fulfilmentEndsAt));
  if (!o.fulfilAt) return "";
  const from = new Date(o.fulfilAt);
  return o.fulfilUntil ? formatIstTimeRange(from, new Date(o.fulfilUntil)) : formatIstTime(from);
}

/** Rules 1 and 2: one row per item line of the orders that count. */
export function orderExportRows(
  orders: readonly ExportOrder[],
  drops: readonly ExportDrop[],
  menuOrderLabel: string,
): ExportRow[] {
  const dropById = new Map(drops.map((d) => [d.id, d]));
  const counted = orders
    .filter((o) => o.holdsStock && o.displayState !== "CANCELLED")
    .map((o, i) => ({ o, i }))
    // By day; the loader's oldest-first order within a day (a stable tie-break).
    .sort((a, b) => (a.o.dispatchDay === b.o.dispatchDay ? a.i - b.i : a.o.dispatchDay < b.o.dispatchDay ? -1 : 1))
    .map(({ o }) => o);

  const rows: ExportRow[] = [];
  for (const o of counted) {
    const drop = o.dropId ? dropById.get(o.dropId) : undefined;
    const source = drop?.title ?? menuOrderLabel;
    const when = whenOf(o, drop);
    o.items.forEach((line, i) => rows.push({ order: o, line, first: i === 0, source, when }));
  }
  return rows;
}

/** The whole file: header row, then one row per line (rule 4 for the format). */
export function buildOrderExportCsv(
  orders: readonly ExportOrder[],
  drops: readonly ExportDrop[],
  menuOrderLabel: string,
): string {
  const header = ORDER_EXPORT_COLUMNS.map((c) => csvText(c.header));
  const body = orderExportRows(orders, drops, menuOrderLabel).map((r) => ORDER_EXPORT_COLUMNS.map((c) => c.value(r)));
  return csvFileForExcel([header, ...body]);
}

/** "sams-bakes-orders-2026-12-06.csv", or "…-2026-12-01-to-2026-12-07.csv". No customer data. */
export function orderExportFilename(slug: string, fromDay: string, toDay: string): string {
  return fromDay === toDay ? `${slug}-orders-${fromDay}.csv` : `${slug}-orders-${fromDay}-to-${toDay}.csv`;
}
