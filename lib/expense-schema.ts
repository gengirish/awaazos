/** Wire schema for /api/expenses (rules in lib/expense.ts). */

import { z } from "zod";

import { rupeesToPaise } from "@/lib/currency";
import { MAX_EXPENSE_NOTE, MAX_EXPENSE_PAISE, isDayKey, isExpenseCategory } from "@/lib/expense";

function isWholePaise(n: number): boolean {
  try {
    rupeesToPaise(n);
    return true;
  } catch {
    return false;
  }
}

/** An amount in rupees on the wire: at least 1 paisa, whole paise, at most MAX_EXPENSE_PAISE. */
export const expenseAmountInRupeesSchema = z
  .number({ error: "Enter the amount in rupees" })
  .refine((n) => Number.isFinite(n) && n >= 0.01, "Enter an amount above 0")
  .refine(isWholePaise, "At most 2 decimal places")
  .refine((n) => n * 100 <= MAX_EXPENSE_PAISE, "Amount looks too high");

const categorySchema = z.string({ error: "Pick a category" }).refine(isExpenseCategory, "Pick one of the categories");

const dayKeySchema = z.string({ error: "Pick a date" }).refine(isDayKey, "Pick a valid date");

/** Trimmed; empty becomes null. */
const noteSchema = z
  .string()
  .trim()
  .max(MAX_EXPENSE_NOTE, `At most ${MAX_EXPENSE_NOTE} characters`)
  .transform((s) => (s === "" ? null : s))
  .nullable();

const dropIdSchema = z.string().min(1).max(64).nullable();

export const expenseCreateSchema = z
  .object({
    amountInRupees: expenseAmountInRupeesSchema,
    category: categorySchema,
    spentOn: dayKeySchema,
    note: noteSchema.optional(),
    dropId: dropIdSchema.optional(),
    repeatsMonthly: z.boolean().optional(),
  })
  .strict();

export type ExpenseCreateBody = z.infer<typeof expenseCreateSchema>;

/** PATCH: any of the same fields, plus `endedOn` (stop or resume repeating). */
export const expenseUpdateSchema = z
  .object({
    amountInRupees: expenseAmountInRupeesSchema.optional(),
    category: categorySchema.optional(),
    spentOn: dayKeySchema.optional(),
    note: noteSchema.optional(),
    dropId: dropIdSchema.optional(),
    repeatsMonthly: z.boolean().optional(),
    endedOn: dayKeySchema.nullable().optional(),
  })
  .strict()
  .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Nothing to change" });

export type ExpenseUpdateBody = z.infer<typeof expenseUpdateSchema>;
