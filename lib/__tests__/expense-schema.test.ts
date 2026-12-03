import { describe, expect, it } from "vitest";

import { MAX_EXPENSE_NOTE, MAX_EXPENSE_PAISE } from "@/lib/expense";
import { expenseCreateSchema, expenseUpdateSchema } from "@/lib/expense-schema";

const ok = { amountInRupees: 1100, category: "gas_power", spentOn: "2026-11-20" };

describe("expenseCreateSchema", () => {
  it("accepts the minimum body", () => {
    expect(expenseCreateSchema.parse(ok)).toEqual(ok);
  });

  it("accepts every optional field", () => {
    const body = { ...ok, note: "  cylinder  ", dropId: "d1", repeatsMonthly: false };
    expect(expenseCreateSchema.parse(body)).toEqual({ ...body, note: "cylinder" });
  });

  it("trims the note and turns blank into null", () => {
    expect(expenseCreateSchema.parse({ ...ok, note: "   " }).note).toBeNull();
    expect(expenseCreateSchema.parse({ ...ok, note: null }).note).toBeNull();
  });

  it("note: exactly the limit passes, one over fails (measured after trimming)", () => {
    expect(expenseCreateSchema.safeParse({ ...ok, note: "a".repeat(MAX_EXPENSE_NOTE) }).success).toBe(true);
    expect(expenseCreateSchema.safeParse({ ...ok, note: ` ${"a".repeat(MAX_EXPENSE_NOTE)} ` }).success).toBe(true);
    expect(expenseCreateSchema.safeParse({ ...ok, note: "a".repeat(MAX_EXPENSE_NOTE + 1) }).success).toBe(false);
  });

  it("amount: 1 paisa to the maximum, whole paise only", () => {
    expect(expenseCreateSchema.safeParse({ ...ok, amountInRupees: 0.01 }).success).toBe(true);
    expect(expenseCreateSchema.safeParse({ ...ok, amountInRupees: MAX_EXPENSE_PAISE / 100 }).success).toBe(true);
    for (const bad of [0, -5, 0.001, 10.005, MAX_EXPENSE_PAISE / 100 + 0.01, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(expenseCreateSchema.safeParse({ ...ok, amountInRupees: bad }).success, String(bad)).toBe(false);
    }
    expect(expenseCreateSchema.safeParse({ ...ok, amountInRupees: "100" }).success).toBe(false);
  });

  it("category must be on the list", () => {
    expect(expenseCreateSchema.safeParse({ ...ok, category: "stock" }).success).toBe(true);
    expect(expenseCreateSchema.safeParse({ ...ok, category: "bribes" }).success).toBe(false);
    expect(expenseCreateSchema.safeParse({ ...ok, category: 3 }).success).toBe(false);
  });

  it("spentOn must be a real day key", () => {
    expect(expenseCreateSchema.safeParse({ ...ok, spentOn: "2026-02-29" }).success).toBe(false);
    expect(expenseCreateSchema.safeParse({ ...ok, spentOn: "20/11/2026" }).success).toBe(false);
    expect(expenseCreateSchema.safeParse({ ...ok, spentOn: "2026-11-20T10:00:00Z" }).success).toBe(false);
  });

  it("requires amount, category and spentOn; refuses unknown keys", () => {
    for (const key of ["amountInRupees", "category", "spentOn"] as const) {
      const { [key]: _omit, ...rest } = ok;
      void _omit;
      expect(expenseCreateSchema.safeParse(rest).success, key).toBe(false);
    }
    expect(expenseCreateSchema.safeParse({ ...ok, vendorId: "other" }).success).toBe(false);
    expect(expenseCreateSchema.safeParse({ ...ok, endedOn: "2026-11-20" }).success).toBe(false);
  });

  it("repeatsMonthly must be a boolean", () => {
    expect(expenseCreateSchema.safeParse({ ...ok, repeatsMonthly: "yes" }).success).toBe(false);
  });
});

describe("expenseUpdateSchema", () => {
  it("accepts any single field", () => {
    expect(expenseUpdateSchema.safeParse({ amountInRupees: 5 }).success).toBe(true);
    expect(expenseUpdateSchema.safeParse({ category: "rent" }).success).toBe(true);
    expect(expenseUpdateSchema.safeParse({ note: null }).success).toBe(true);
    expect(expenseUpdateSchema.safeParse({ dropId: null }).success).toBe(true);
    expect(expenseUpdateSchema.safeParse({ repeatsMonthly: true }).success).toBe(true);
  });

  it("endedOn can stop (a day) or resume (null) a repeating cost", () => {
    expect(expenseUpdateSchema.parse({ endedOn: "2026-11-30" }).endedOn).toBe("2026-11-30");
    expect(expenseUpdateSchema.parse({ endedOn: null }).endedOn).toBeNull();
    expect(expenseUpdateSchema.safeParse({ endedOn: "2026-11-31" }).success).toBe(false);
  });

  it("an empty body changes nothing and is refused", () => {
    expect(expenseUpdateSchema.safeParse({}).success).toBe(false);
  });

  it("applies the same field rules", () => {
    expect(expenseUpdateSchema.safeParse({ amountInRupees: 0 }).success).toBe(false);
    expect(expenseUpdateSchema.safeParse({ category: "x" }).success).toBe(false);
    expect(expenseUpdateSchema.safeParse({ spentOn: "nope" }).success).toBe(false);
    expect(expenseUpdateSchema.safeParse({ note: "a".repeat(MAX_EXPENSE_NOTE + 1) }).success).toBe(false);
    expect(expenseUpdateSchema.safeParse({ id: "x", amountInRupees: 5 }).success).toBe(false);
  });
});
