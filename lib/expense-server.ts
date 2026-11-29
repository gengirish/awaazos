import type { Prisma, PrismaClient, StallType } from "@prisma/client";

import { rupeesToPaise } from "@/lib/currency";
import {
  type CostMethod,
  type ExpenseDto,
  type ExpenseOccurrence,
  dayKeyToDbDate,
  dbDateToDayKey,
  expandExpenses,
  resolveCostMethod,
} from "@/lib/expense";
import type { ExpenseCreateBody, ExpenseUpdateBody } from "@/lib/expense-schema";
import { ALL_TIME_FROM } from "@/lib/profit";
import { storeKind } from "@/lib/store-vocabulary";

/**
 * Database side of expenses. Rules in the header of lib/expense.ts. Every
 * query here is scoped by `vendorId`.
 */

type Db = PrismaClient | Prisma.TransactionClient;

export const EXPENSE_SELECT = {
  id: true,
  amountPaise: true,
  category: true,
  spentOn: true,
  note: true,
  dropId: true,
  repeatsMonthly: true,
  endedOn: true,
} satisfies Prisma.ExpenseSelect;

type ExpenseSelected = Prisma.ExpenseGetPayload<{ select: typeof EXPENSE_SELECT }>;

export function toExpenseDto(row: ExpenseSelected): ExpenseDto {
  return {
    id: row.id,
    amountPaise: row.amountPaise,
    category: row.category,
    spentOn: dbDateToDayKey(row.spentOn),
    note: row.note,
    dropId: row.dropId,
    repeatsMonthly: row.repeatsMonthly,
    endedOn: row.endedOn ? dbDateToDayKey(row.endedOn) : null,
  };
}

/** Rows that can count between two day keys: one-offs dated inside, repeating ones live in it. */
function inRangeWhere(vendorId: string, fromDay: string, toDay: string): Prisma.ExpenseWhereInput {
  const from = dayKeyToDbDate(fromDay);
  const to = dayKeyToDbDate(toDay);
  return {
    vendorId,
    OR: [
      { repeatsMonthly: false, spentOn: { gte: from, lte: to } },
      { repeatsMonthly: true, spentOn: { lte: to }, OR: [{ endedOn: null }, { endedOn: { gte: from } }] },
    ],
  };
}

/** The expense rows that count in a period, newest first (the Profit tab's list). */
export async function listExpensesInRange(
  db: Db,
  vendorId: string,
  fromDay: string,
  toDay: string,
): Promise<ExpenseDto[]> {
  const rows = await db.expense.findMany({
    where: inRangeWhere(vendorId, fromDay, toDay),
    orderBy: [{ spentOn: "desc" }, { createdAt: "desc" }],
    select: EXPENSE_SELECT,
  });
  return rows.map(toExpenseDto);
}

/** Every time an expense counts in a period, repeating costs expanded (lib/expense.ts rule 3). */
export async function loadExpenseOccurrences(
  db: Db,
  vendorId: string,
  fromDay: string,
  toDay: string,
): Promise<ExpenseOccurrence[]> {
  const rows = await listExpensesInRange(db, vendorId, fromDay, toDay);
  return expandExpenses(rows, fromDay, toDay);
}

// ─── Writes ──────────────────────────────────────────────────────────

/** A vendor keeps at most this many expense rows (repeating ones count once). */
export const MAX_EXPENSES_PER_VENDOR = 2000;

/** A rule refusal: the route turns it into a 4xx `{ error: code }`. */
export class ExpenseRuleError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(code);
  }
}

/** The vendor's cost method with AUTO resolved by store kind. */
export async function vendorCostMethod(
  db: Db,
  vendor: { id: string; stallType: StallType | null },
): Promise<CostMethod> {
  const settings = await db.vendorSettings.findUnique({
    where: { vendorId: vendor.id },
    select: { costMethod: true },
  });
  return resolveCostMethod(settings?.costMethod, storeKind(vendor.stallType));
}

type Fields = {
  category: string;
  spentOn: string;
  repeatsMonthly: boolean;
  endedOn: string | null;
  dropId: string | null;
};

async function assertFields(
  db: Db,
  vendorId: string,
  f: Fields,
  opts: { today: string; method: CostMethod; stockAllowed: boolean },
): Promise<void> {
  if (f.spentOn > opts.today) throw new ExpenseRuleError(400, "future_day");
  if (f.spentOn < ALL_TIME_FROM) throw new ExpenseRuleError(400, "before_records");
  if (f.repeatsMonthly && f.dropId) throw new ExpenseRuleError(400, "repeat_with_drop");
  if (f.endedOn && f.endedOn < f.spentOn) throw new ExpenseRuleError(400, "ended_before_start");
  if (f.category === "stock" && opts.method === "ITEM_COST" && !opts.stockAllowed) {
    throw new ExpenseRuleError(400, "stock_counted_by_item_cost");
  }
  if (f.dropId) {
    const drop = await db.drop.findFirst({ where: { id: f.dropId, vendorId }, select: { id: true } });
    if (!drop) throw new ExpenseRuleError(400, "drop_not_found");
  }
}

export async function createExpense(
  db: PrismaClient,
  input: { vendorId: string; userId: string | null; method: CostMethod; today: string; body: ExpenseCreateBody },
): Promise<ExpenseDto> {
  const { vendorId, body } = input;
  const fields: Fields = {
    category: body.category,
    spentOn: body.spentOn,
    repeatsMonthly: body.repeatsMonthly ?? false,
    endedOn: null,
    dropId: body.dropId ?? null,
  };
  await assertFields(db, vendorId, fields, { today: input.today, method: input.method, stockAllowed: false });

  const count = await db.expense.count({ where: { vendorId } });
  if (count >= MAX_EXPENSES_PER_VENDOR) throw new ExpenseRuleError(409, "expense_limit_reached");

  const row = await db.expense.create({
    data: {
      vendorId,
      amountPaise: rupeesToPaise(body.amountInRupees),
      category: fields.category,
      spentOn: dayKeyToDbDate(fields.spentOn),
      note: body.note ?? null,
      dropId: fields.dropId,
      repeatsMonthly: fields.repeatsMonthly,
      createdByUserId: input.userId,
    },
    select: EXPENSE_SELECT,
  });
  return toExpenseDto(row);
}

/** Partial update. An unknown id or another vendor's row is ExpenseRuleError(404). */
export async function updateExpense(
  db: PrismaClient,
  input: { vendorId: string; id: string; method: CostMethod; today: string; body: ExpenseUpdateBody },
): Promise<ExpenseDto> {
  const { vendorId, id, body } = input;
  const existing = await db.expense.findFirst({ where: { id, vendorId }, select: EXPENSE_SELECT });
  if (!existing) throw new ExpenseRuleError(404, "Not found");
  const cur = toExpenseDto(existing);

  const repeatsMonthly = body.repeatsMonthly ?? cur.repeatsMonthly;
  const next: Fields = {
    category: body.category ?? cur.category,
    spentOn: body.spentOn ?? cur.spentOn,
    repeatsMonthly,
    // Only a repeating row has an end.
    endedOn: repeatsMonthly ? (body.endedOn !== undefined ? body.endedOn : cur.endedOn) : null,
    dropId: body.dropId !== undefined ? body.dropId : cur.dropId,
  };
  // An old stock row stays editable; only moving a row into stock is refused.
  const stockAllowed = next.category === cur.category;
  await assertFields(db, vendorId, next, { today: input.today, method: input.method, stockAllowed });

  const data: Prisma.ExpenseUncheckedUpdateManyInput = {
    category: next.category,
    spentOn: dayKeyToDbDate(next.spentOn),
    repeatsMonthly: next.repeatsMonthly,
    endedOn: next.endedOn ? dayKeyToDbDate(next.endedOn) : null,
    dropId: next.dropId,
  };
  if (body.amountInRupees !== undefined) data.amountPaise = rupeesToPaise(body.amountInRupees);
  if (body.note !== undefined) data.note = body.note;

  const result = await db.expense.updateMany({ where: { id, vendorId }, data });
  if (result.count === 0) throw new ExpenseRuleError(404, "Not found");
  const row = await db.expense.findFirst({ where: { id, vendorId }, select: EXPENSE_SELECT });
  if (!row) throw new ExpenseRuleError(404, "Not found");
  return toExpenseDto(row);
}

export async function deleteExpense(db: Db, vendorId: string, id: string): Promise<void> {
  const result = await db.expense.deleteMany({ where: { id, vendorId } });
  if (result.count === 0) throw new ExpenseRuleError(404, "Not found");
}

/** Every row linked to one of this vendor's drops, newest first. Null when the drop isn't theirs. */
export async function listExpensesForDrop(db: Db, vendorId: string, dropId: string): Promise<ExpenseDto[] | null> {
  const drop = await db.drop.findFirst({ where: { id: dropId, vendorId }, select: { id: true } });
  if (!drop) return null;
  const rows = await db.expense.findMany({
    where: { vendorId, dropId },
    orderBy: [{ spentOn: "desc" }, { createdAt: "desc" }],
    select: EXPENSE_SELECT,
  });
  return rows.map(toExpenseDto);
}
