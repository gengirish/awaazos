import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { SUPPORT_ORDERS_PAGE_SIZE } from "@/lib/support-view";
import {
  SUPPORT_ORDER_DETAIL_SELECT,
  SUPPORT_ORDER_LIST_SELECT,
  SUPPORT_STORE_SELECT,
} from "@/lib/support-view-selects";
import type { ParsedTransactionListQuery } from "@/lib/transaction-list-params";

/**
 * Database side of the read-only support view. Rules in the header of
 * lib/support-view.ts. Every read here is keyed on one `vendorId` whose
 * owner's grant the page has just checked (and logged); these functions do
 * not check it themselves, so call them only after `liveSupportGrant` and
 * `logSupportView` (lib/support-access-server.ts).
 *
 * The selects are hand-written allowlists in lib/support-view-selects.ts;
 * lib/__tests__/support-view.test.ts walks them and fails on any buyer-PII or
 * cost key.
 */

export type SupportOrderRow = Prisma.TransactionGetPayload<{ select: typeof SUPPORT_ORDER_LIST_SELECT }> & {
  /** The buyer's phone, last 4 digits only; null when the bill has none. */
  phoneLast4: string | null;
};
export type SupportOrderDetail = Prisma.TransactionGetPayload<{ select: typeof SUPPORT_ORDER_DETAIL_SELECT }> & {
  phoneLast4: string | null;
};

export async function loadSupportStore(vendorId: string) {
  return prisma.vendor.findUnique({ where: { id: vendorId }, select: SUPPORT_STORE_SELECT });
}

/**
 * Rule 1: the last 4 digits of each bill's buyer phone, cut in Postgres so the
 * full number never comes back. Digits only, like `lastFourDigits`.
 */
async function phoneLast4ByTxn(vendorId: string, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.$queryRaw<{ id: string; last4: string | null }[]>`
    SELECT "id", right(regexp_replace("customerPhone", '\\D', '', 'g'), 4) AS "last4"
    FROM "transactions"
    WHERE "vendorId" = ${vendorId} AND "id" IN (${Prisma.join(ids)}) AND "customerPhone" IS NOT NULL`;
  return new Map(rows.filter((r) => r.last4).map((r) => [r.id, r.last4!]));
}

function listWhere(vendorId: string, q: ParsedTransactionListQuery): Prisma.TransactionWhereInput {
  // Rule 4: the seller's /transactions filters (lib/transactions-list.ts).
  return {
    vendorId,
    archivedAt: null,
    ...(q.paymentStatus ? { paymentStatus: q.paymentStatus } : {}),
    ...(q.paymentMethod ? { paymentMethod: q.paymentMethod } : {}),
    ...(q.source ? { source: q.source } : {}),
    ...(q.from || q.to
      ? { createdAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } }
      : {}),
  };
}

export async function listSupportOrders(
  vendorId: string,
  q: ParsedTransactionListQuery,
): Promise<{ rows: SupportOrderRow[]; total: number }> {
  const where = listWhere(vendorId, q);
  const [rows, total] = await Promise.all([
    prisma.transaction.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (q.page - 1) * SUPPORT_ORDERS_PAGE_SIZE,
      take: SUPPORT_ORDERS_PAGE_SIZE,
      select: SUPPORT_ORDER_LIST_SELECT,
    }),
    prisma.transaction.count({ where }),
  ]);
  const last4 = await phoneLast4ByTxn(
    vendorId,
    rows.map((r) => r.id),
  );
  return { rows: rows.map((r) => ({ ...r, phoneLast4: last4.get(r.id) ?? null })), total };
}

/** One bill by its number within this store (support and the seller talk in bill numbers). */
export async function loadSupportOrder(vendorId: string, billNumber: string): Promise<SupportOrderDetail | null> {
  const row = await prisma.transaction.findFirst({
    where: { vendorId, billNumber, archivedAt: null },
    select: SUPPORT_ORDER_DETAIL_SELECT,
  });
  if (!row) return null;
  const last4 = await phoneLast4ByTxn(vendorId, [row.id]);
  return { ...row, phoneLast4: last4.get(row.id) ?? null };
}
