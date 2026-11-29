import { Prisma, type PrismaClient } from "@prisma/client";

import { billableTxnSql } from "@/lib/drops";
import { dayKeyToDbDate, dbDateToDayKey, type CostMethod } from "@/lib/expense";
import { dropKept, EMPTY_SALES, type DropProfitRow, type SalesTotals } from "@/lib/profit";

/**
 * Database side of a pre-order's profit (lib/profit.ts rule 6). Every query is
 * scoped by `vendorId`. Two reads however many pre-orders are asked for: one
 * grouped SQL over their bills and lines, one over their linked expenses.
 */

type Db = PrismaClient | Prisma.TransactionClient;

export type DropProfitRange = { fromDay: string; toDay: string } | { dropIds: string[] };

type SalesRow = {
  dropId: string;
  billCount: bigint | number;
  taxPaise: bigint | number | null;
  deliveryFeesPaise: bigint | number | null;
  goodsPaise: bigint | number | null;
  unitsSold: bigint | number | null;
  itemCostPaise: bigint | number | null;
  unitsWithoutCost: bigint | number | null;
};

const n = (v: bigint | number | null | undefined): number => (v == null ? 0 : Number(v));

/**
 * Pre-orders (not drafts) of this vendor, by cooking day or by id, that have at
 * least one billable bill or one linked expense, newest cooking day first.
 */
export async function loadDropProfits(
  db: Db,
  vendorId: string,
  range: DropProfitRange,
  costMethod: CostMethod,
): Promise<DropProfitRow[]> {
  if ("dropIds" in range && range.dropIds.length === 0) return [];

  const drops = await db.drop.findMany({
    where: {
      vendorId,
      status: { not: "DRAFT" },
      ...("dropIds" in range
        ? { id: { in: range.dropIds } }
        : { date: { gte: dayKeyToDbDate(range.fromDay), lte: dayKeyToDbDate(range.toDay) } }),
    },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    select: { id: true, title: true, date: true },
  });
  if (drops.length === 0) return [];
  const ids = drops.map((d) => d.id);

  const [salesRows, expenses] = await Promise.all([
    db.$queryRaw<SalesRow[]>`
      WITH bills AS (
        SELECT t."dropId" AS "dropId",
               COUNT(*) AS "billCount",
               COALESCE(SUM(t."taxPaise"), 0) AS "taxPaise",
               COALESCE(SUM(t."deliveryFeePaise"), 0) AS "deliveryFeesPaise"
        FROM transactions t
        WHERE t."vendorId" = ${vendorId}
          AND t."dropId" IN (${Prisma.join(ids)})
          AND ${billableTxnSql}
        GROUP BY t."dropId"
      ), lines AS (
        SELECT t."dropId" AS "dropId",
               COALESCE(SUM(oi."totalPaise" - oi."discountPaise"), 0) AS "goodsPaise",
               COALESCE(SUM(oi."qty"), 0) AS "unitsSold",
               COALESCE(SUM(CASE WHEN oi."costInPaise" IS NOT NULL THEN oi."costInPaise"::bigint * oi."qty" ELSE 0 END), 0) AS "itemCostPaise",
               COALESCE(SUM(CASE WHEN oi."costInPaise" IS NULL THEN oi."qty" ELSE 0 END), 0) AS "unitsWithoutCost"
        FROM order_items oi
        JOIN transactions t ON t."id" = oi."transactionId"
        WHERE t."vendorId" = ${vendorId}
          AND t."dropId" IN (${Prisma.join(ids)})
          AND ${billableTxnSql}
        GROUP BY t."dropId"
      )
      SELECT b."dropId", b."billCount", b."taxPaise", b."deliveryFeesPaise",
             l."goodsPaise", l."unitsSold", l."itemCostPaise", l."unitsWithoutCost"
      FROM bills b LEFT JOIN lines l ON l."dropId" = b."dropId"`,
    db.expense.findMany({
      where: { vendorId, dropId: { in: ids } },
      select: { dropId: true, category: true, amountPaise: true },
    }),
  ]);

  const salesByDrop = new Map<string, SalesTotals>();
  for (const r of salesRows) {
    salesByDrop.set(r.dropId, {
      ...EMPTY_SALES,
      billCount: n(r.billCount),
      taxPaise: n(r.taxPaise),
      deliveryFeesPaise: n(r.deliveryFeesPaise),
      goodsPaise: n(r.goodsPaise),
      unitsSold: n(r.unitsSold),
      itemCostPaise: n(r.itemCostPaise),
      unitsWithoutCost: n(r.unitsWithoutCost),
    });
  }
  const expensesByDrop = new Map<string, { category: string; amountPaise: number }[]>();
  for (const e of expenses) {
    if (!e.dropId) continue;
    const list = expensesByDrop.get(e.dropId) ?? [];
    list.push({ category: e.category, amountPaise: e.amountPaise });
    expensesByDrop.set(e.dropId, list);
  }

  const out: DropProfitRow[] = [];
  for (const d of drops) {
    const sales = salesByDrop.get(d.id) ?? EMPTY_SALES;
    const linked = expensesByDrop.get(d.id) ?? [];
    if (sales.billCount === 0 && linked.length === 0) continue;
    out.push({
      ...dropKept({ costMethod, sales, linkedExpenses: linked }),
      dropId: d.id,
      title: d.title,
      dateKey: dbDateToDayKey(d.date),
      billCount: sales.billCount,
    });
  }
  return out;
}
