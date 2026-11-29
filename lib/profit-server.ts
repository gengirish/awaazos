import { Prisma, type PrismaClient } from "@prisma/client";

import { billableTxnSql } from "@/lib/drops";
import {
  type CostMethod,
  type CostMethodSetting,
  type ExpenseDto,
  type ExpenseOccurrence,
  resolveCostMethod,
} from "@/lib/expense";
import { listExpensesInRange, loadExpenseOccurrences } from "@/lib/expense-server";
import { stockLeftByMenuItem, stockLeftByVariant } from "@/lib/inventory-server";
import { unitCostFor } from "@/lib/item-cost";
import {
  type ProfitPeriod,
  type ProfitSummary,
  type SalesTotals,
  computeProfit,
  istDayEndInstant,
  istDayStartInstant,
} from "@/lib/profit";
import type { StoreKind } from "@/lib/store-vocabulary";

/**
 * Database side of the Profit tab (rules in lib/profit.ts). Every query is
 * scoped by `vendorId`. Read on page render only: nothing here writes.
 */

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * The instant a bill counts on, the same one `DailySummary` uses: a counter
 * sale is credited to the IST day it was rung up (`createdAt`; an offline
 * sale's `createdAt` is its `clientCreatedAt`, app/api/transactions/route.ts),
 * a storefront order to the IST day it was paid (`paidAt`, lib/drops.ts
 * `applyToDailySummary`). Keeping the rule means Sales and Profit never
 * disagree about which month a bill belongs to. `paidAt` is always set on a
 * PAID storefront order; the COALESCE is only a guard.
 */
const BILL_AT = Prisma.sql`(CASE WHEN t."source" = 'STOREFRONT' THEN COALESCE(t."paidAt", t."createdAt") ELSE t."createdAt" END)`;

function inPeriod(from: Date, to: Date) {
  return Prisma.sql`${BILL_AT} >= ${from} AND ${BILL_AT} <= ${to}`;
}

// ─── Sales totals ───────────────────────────────────────────────────

/** Σ over the billable bills dated in [fromInstant, toInstant] (see `SalesTotals`). */
export async function loadSalesTotals(
  db: Db,
  vendorId: string,
  fromInstant: Date,
  toInstant: Date,
): Promise<SalesTotals> {
  const [lines, bills] = await Promise.all([
    db.$queryRaw<
      { goods: bigint; units: bigint; cost: bigint; nocost: bigint }[]
    >(Prisma.sql`
      SELECT
        COALESCE(SUM(oi."totalPaise" - oi."discountPaise"), 0)::bigint AS goods,
        COALESCE(SUM(oi."qty"), 0)::bigint AS units,
        COALESCE(SUM(CASE WHEN oi."costInPaise" IS NOT NULL THEN oi."costInPaise"::bigint * oi."qty" ELSE 0 END), 0)::bigint AS cost,
        COALESCE(SUM(CASE WHEN oi."costInPaise" IS NULL THEN oi."qty" ELSE 0 END), 0)::bigint AS nocost
      FROM order_items oi
      INNER JOIN transactions t ON t.id = oi."transactionId"
      WHERE t."vendorId" = ${vendorId}
        AND ${billableTxnSql}
        AND ${inPeriod(fromInstant, toInstant)}
    `),
    // Bill-level fields summed once per bill, never per line.
    db.$queryRaw<{ bills: bigint; delivery: bigint; tax: bigint }[]>(Prisma.sql`
      SELECT
        COUNT(*)::bigint AS bills,
        COALESCE(SUM(t."deliveryFeePaise"), 0)::bigint AS delivery,
        COALESCE(SUM(t."taxPaise"), 0)::bigint AS tax
      FROM transactions t
      WHERE t."vendorId" = ${vendorId}
        AND ${billableTxnSql}
        AND ${inPeriod(fromInstant, toInstant)}
    `),
  ]);
  const l = lines[0];
  const b = bills[0];
  return {
    billCount: Number(b?.bills ?? 0),
    goodsPaise: Number(l?.goods ?? 0),
    deliveryFeesPaise: Number(b?.delivery ?? 0),
    taxPaise: Number(b?.tax ?? 0),
    unitsSold: Number(l?.units ?? 0),
    itemCostPaise: Number(l?.cost ?? 0),
    unitsWithoutCost: Number(l?.nocost ?? 0),
  };
}

// ─── AwaazDo plan charges ───────────────────────────────────────────

/**
 * What the store paid us in the period: `subscription.charged` events with an
 * amount, one per payment (the verify step and the webhook can both record the
 * same payment under different event ids, so de-duplicate on `paymentId`),
 * less what a referral free month paid back (`ReferralCredit.refundPaise`, the
 * same netting lib/sales-earnings-server.ts does: a refunded rupee was never
 * spent). Dated on the event, like the billing page's payment history.
 */
export async function loadPlanChargesPaise(
  db: Db,
  vendorId: string,
  fromInstant: Date,
  toInstant: Date,
): Promise<number> {
  const events = await db.subscriptionEvent.findMany({
    where: {
      vendorId,
      event: "subscription.charged",
      amountPaise: { gt: 0 },
      createdAt: { gte: fromInstant, lte: toInstant },
    },
    orderBy: { createdAt: "asc" },
    select: { razorpayEventId: true, paymentId: true, amountPaise: true },
  });
  if (events.length === 0) return 0;

  const seen = new Set<string>();
  const charges: { paymentId: string | null; amountPaise: number }[] = [];
  for (const e of events) {
    const key = e.paymentId ?? `event:${e.razorpayEventId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    charges.push({ paymentId: e.paymentId, amountPaise: e.amountPaise ?? 0 });
  }

  const paymentIds = charges.flatMap((c) => (c.paymentId ? [c.paymentId] : []));
  const credits = paymentIds.length
    ? await db.referralCredit.findMany({
        where: { vendorId, paymentId: { in: paymentIds } },
        select: { paymentId: true, refundPaise: true },
      })
    : [];
  const refunded = new Map(credits.map((c) => [c.paymentId, c.refundPaise]));

  let total = 0;
  for (const c of charges) {
    const back = (c.paymentId && refunded.get(c.paymentId)) || 0;
    total += Math.max(0, c.amountPaise - back);
  }
  return total;
}

// ─── Best earners ───────────────────────────────────────────────────

export type BestEarnerRow = {
  /** menuItemId, or the name for a deleted item. */
  key: string;
  name: string;
  units: number;
  /** Money net of discount minus cost × qty, over lines that have a cost. */
  profitPaise: number;
};

export async function loadBestEarners(
  db: Db,
  vendorId: string,
  fromInstant: Date,
  toInstant: Date,
  limit = 10,
): Promise<BestEarnerRow[]> {
  const rows = await db.$queryRaw<{ k: string; name: string; units: bigint; profit: bigint }[]>(Prisma.sql`
    SELECT COALESCE(oi."menuItemId", 'name:' || oi."name") AS k,
      MAX(oi."name") AS name,
      SUM(oi."qty")::bigint AS units,
      SUM((oi."totalPaise" - oi."discountPaise") - oi."costInPaise"::bigint * oi."qty")::bigint AS profit
    FROM order_items oi
    INNER JOIN transactions t ON t.id = oi."transactionId"
    WHERE t."vendorId" = ${vendorId}
      AND ${billableTxnSql}
      AND ${inPeriod(fromInstant, toInstant)}
      AND oi."costInPaise" IS NOT NULL
    GROUP BY 1
    ORDER BY profit DESC, name ASC
    LIMIT ${limit}
  `);
  return rows.map((r) => ({ key: r.k, name: r.name, units: Number(r.units), profitPaise: Number(r.profit) }));
}

// ─── Goods stock table ──────────────────────────────────────────────

export type StockTableRow = {
  key: string;
  name: string;
  /** The size or colour, for an item sold by variant. */
  variantLabel: string | null;
  boughtQty: number;
  /** Σ qty × unit cost over purchases that recorded a cost. */
  boughtPaise: number;
  soldQty: number;
  /** Money net of discount. */
  soldPaise: number;
  /** Over sold lines that have a cost; null when none has. */
  profitPaise: number | null;
  /** Derived stock left now (inventory-server), null = not tracked. */
  left: number | null;
  /** left × current cost; 0 when left ≤ 0; null without a cost or tracking. */
  valuePaise: number | null;
};

const MAX_STOCK_ROWS = 300;

type SoldAgg = { qty: number; paise: number; profit: number | null };

export async function loadStockTable(
  db: Db,
  vendorId: string,
  fromInstant: Date,
  toInstant: Date,
  now: Date = new Date(),
): Promise<StockTableRow[]> {
  const items = await db.menuItem.findMany({
    where: {
      vendorId,
      archivedAt: null,
      OR: [{ stockQty: { not: null } }, { variants: { some: { stockQty: { not: null } } } }],
    },
    orderBy: { name: "asc" },
    take: MAX_STOCK_ROWS,
    select: {
      id: true,
      name: true,
      stockQty: true,
      stockCountedAt: true,
      costInPaise: true,
      variants: {
        orderBy: { sortOrder: "asc" },
        select: { id: true, label: true, stockQty: true, stockCountedAt: true, costInPaise: true },
      },
    },
  });
  if (items.length === 0) return [];

  const itemIds = items.map((i) => i.id);
  const [leftItems, leftVariants, sold, bought] = await Promise.all([
    stockLeftByMenuItem(
      db,
      vendorId,
      items.map((i) => ({ id: i.id, stockQty: i.stockQty, stockCountedAt: i.stockCountedAt })),
      now,
    ),
    stockLeftByVariant(
      db,
      vendorId,
      items.flatMap((i) => i.variants.map((v) => ({ id: v.id, stockQty: v.stockQty, stockCountedAt: v.stockCountedAt }))),
      now,
    ),
    db.$queryRaw<
      { itemId: string; variantId: string | null; qty: bigint; paise: bigint; costed: bigint; profit: bigint }[]
    >(Prisma.sql`
      SELECT oi."menuItemId" AS "itemId", oi."variantId" AS "variantId",
        SUM(oi."qty")::bigint AS qty,
        SUM(oi."totalPaise" - oi."discountPaise")::bigint AS paise,
        COUNT(oi."costInPaise")::bigint AS costed,
        COALESCE(SUM(CASE WHEN oi."costInPaise" IS NOT NULL
          THEN (oi."totalPaise" - oi."discountPaise") - oi."costInPaise"::bigint * oi."qty" ELSE 0 END), 0)::bigint AS profit
      FROM order_items oi
      INNER JOIN transactions t ON t.id = oi."transactionId"
      WHERE t."vendorId" = ${vendorId}
        AND oi."menuItemId" IN (${Prisma.join(itemIds)})
        AND ${billableTxnSql}
        AND ${inPeriod(fromInstant, toInstant)}
      GROUP BY 1, 2
    `),
    db.$queryRaw<{ itemId: string; variantId: string | null; qty: bigint; paise: bigint }[]>(Prisma.sql`
      SELECT sp."menuItemId" AS "itemId", sp."variantId" AS "variantId",
        SUM(sp."qty")::bigint AS qty,
        COALESCE(SUM(CASE WHEN sp."unitCostInPaise" IS NOT NULL THEN sp."qty"::bigint * sp."unitCostInPaise" ELSE 0 END), 0)::bigint AS paise
      FROM stock_purchases sp
      WHERE sp."vendorId" = ${vendorId}
        AND sp."menuItemId" IN (${Prisma.join(itemIds)})
        AND sp."purchasedAt" >= ${fromInstant}
        AND sp."purchasedAt" <= ${toInstant}
      GROUP BY 1, 2
    `),
  ]);

  const soldByItem = new Map<string, SoldAgg>();
  const soldByVariant = new Map<string, SoldAgg>();
  const add = (m: Map<string, SoldAgg>, k: string, r: { qty: bigint; paise: bigint; costed: bigint; profit: bigint }) => {
    const cur = m.get(k) ?? { qty: 0, paise: 0, profit: null };
    cur.qty += Number(r.qty);
    cur.paise += Number(r.paise);
    if (Number(r.costed) > 0) cur.profit = (cur.profit ?? 0) + Number(r.profit);
    m.set(k, cur);
  };
  for (const r of sold) {
    add(soldByItem, r.itemId, r);
    if (r.variantId) add(soldByVariant, r.variantId, r);
  }
  const boughtByItem = new Map<string, { qty: number; paise: number }>();
  const boughtByVariant = new Map<string, { qty: number; paise: number }>();
  const addBought = (m: Map<string, { qty: number; paise: number }>, k: string, r: { qty: bigint; paise: bigint }) => {
    const cur = m.get(k) ?? { qty: 0, paise: 0 };
    cur.qty += Number(r.qty);
    cur.paise += Number(r.paise);
    m.set(k, cur);
  };
  for (const r of bought) {
    addBought(boughtByItem, r.itemId, r);
    if (r.variantId) addBought(boughtByVariant, r.variantId, r);
  }

  const value = (left: number | null, cost: number | null): number | null =>
    left === null || cost === null ? null : left <= 0 ? 0 : left * cost;

  const rows: StockTableRow[] = [];
  for (const item of items) {
    if (item.variants.length > 0) {
      for (const v of item.variants) {
        const s = soldByVariant.get(v.id);
        const b = boughtByVariant.get(v.id);
        const left = leftVariants.get(v.id) ?? null;
        rows.push({
          key: v.id,
          name: item.name,
          variantLabel: v.label,
          boughtQty: b?.qty ?? 0,
          boughtPaise: b?.paise ?? 0,
          soldQty: s?.qty ?? 0,
          soldPaise: s?.paise ?? 0,
          profitPaise: s?.profit ?? null,
          left,
          valuePaise: value(left, unitCostFor(item.costInPaise, v.costInPaise)),
        });
      }
    } else {
      const s = soldByItem.get(item.id);
      const b = boughtByItem.get(item.id);
      const left = leftItems.get(item.id) ?? null;
      rows.push({
        key: item.id,
        name: item.name,
        variantLabel: null,
        boughtQty: b?.qty ?? 0,
        boughtPaise: b?.paise ?? 0,
        soldQty: s?.qty ?? 0,
        soldPaise: s?.paise ?? 0,
        profitPaise: s?.profit ?? null,
        left,
        valuePaise: value(left, item.costInPaise),
      });
    }
  }
  return rows;
}

// ─── The page ───────────────────────────────────────────────────────

export type ProfitPageData = {
  period: ProfitPeriod;
  costMethod: CostMethod;
  costMethodSetting: CostMethodSetting;
  summary: ProfitSummary;
  /** The expense rows that count in the period, for the panel. */
  expenses: ExpenseDto[];
  /** Expanded occurrences (repeats unrolled), for the CSV. */
  occurrences: ExpenseOccurrence[];
  /** ITEM_COST stores only. */
  bestEarners: BestEarnerRow[];
  /** Null when no item or size is stock-tracked. */
  stockTable: StockTableRow[] | null;
  /** Sales by IST day, for the CSV. */
  salesByDay: { day: string; goodsPaise: number; deliveryFeesPaise: number; billCount: number }[];
};

/** `vendorId`'s Profit tab data. `kind` is `storeKind(vendor.stallType)`. */
export async function loadProfitPage(
  db: Db,
  vendorId: string,
  kind: StoreKind,
  period: ProfitPeriod,
  opts: { withDaily?: boolean; now?: Date } = {},
): Promise<ProfitPageData> {
  const now = opts.now ?? new Date();
  const from = istDayStartInstant(period.fromDay);
  const to = istDayEndInstant(period.toDay);

  const settings = await db.vendorSettings.findUnique({ where: { vendorId }, select: { costMethod: true } });
  const costMethodSetting = (settings?.costMethod ?? "AUTO") as CostMethodSetting;
  const costMethod = resolveCostMethod(costMethodSetting, kind);

  const [sales, occurrences, expenses, planChargesPaise, bestEarners, stockTable, salesByDay] = await Promise.all([
    loadSalesTotals(db, vendorId, from, to),
    loadExpenseOccurrences(db, vendorId, period.fromDay, period.toDay),
    listExpensesInRange(db, vendorId, period.fromDay, period.toDay),
    loadPlanChargesPaise(db, vendorId, from, to),
    costMethod === "ITEM_COST" ? loadBestEarners(db, vendorId, from, to) : Promise.resolve([]),
    loadStockTable(db, vendorId, from, to, now),
    opts.withDaily ? loadSalesByDay(db, vendorId, from, to) : Promise.resolve([]),
  ]);

  const summary = computeProfit({ costMethod, sales, expenses: occurrences, planChargesPaise });
  return {
    period,
    costMethod,
    costMethodSetting,
    summary,
    expenses,
    occurrences,
    bestEarners,
    stockTable: stockTable.length > 0 ? stockTable : null,
    salesByDay,
  };
}

/** Bills grouped by the IST day they count on (CSV only). */
async function loadSalesByDay(db: Db, vendorId: string, from: Date, to: Date) {
  const rows = await db.$queryRaw<{ day: string; bills: bigint; goods: bigint; delivery: bigint }[]>(Prisma.sql`
    SELECT to_char((${BILL_AT} AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day,
      COUNT(*)::bigint AS bills,
      COALESCE(SUM(t."subtotalPaise" - t."discountPaise"), 0)::bigint AS goods,
      COALESCE(SUM(t."deliveryFeePaise"), 0)::bigint AS delivery
    FROM transactions t
    WHERE t."vendorId" = ${vendorId}
      AND ${billableTxnSql}
      AND ${inPeriod(from, to)}
    GROUP BY 1
    ORDER BY 1
  `);
  return rows.map((r) => ({
    day: r.day,
    billCount: Number(r.bills),
    goodsPaise: Number(r.goods),
    deliveryFeesPaise: Number(r.delivery),
  }));
}
