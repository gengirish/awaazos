import { describe, expect, it } from "vitest";

import {
  EXPENSE_CATEGORIES,
  type ExpenseRowForExpand,
  categoriesForEntry,
  costMethodSentence,
  dayKey,
  dayKeyToDbDate,
  daysInMonth,
  dbDateToDayKey,
  expandExpenses,
  expenseCategoryLabel,
  isCostMethodSetting,
  isDayKey,
  isExpenseCategory,
  istDayKey,
  resolveCostMethod,
} from "@/lib/expense";

function row(over: Partial<ExpenseRowForExpand> & { id: string; spentOn: string }): ExpenseRowForExpand {
  return { category: "rent", amountPaise: 100_000, repeatsMonthly: false, endedOn: null, dropId: null, ...over };
}

const days = (rows: ReturnType<typeof expandExpenses>) => rows.map((o) => o.day);

describe("isDayKey", () => {
  it("accepts real calendar days, leap day included", () => {
    expect(isDayKey("2026-11-25")).toBe(true);
    expect(isDayKey("2028-02-29")).toBe(true);
    expect(isDayKey("2026-01-31")).toBe(true);
  });
  it("rejects impossible or malformed days", () => {
    expect(isDayKey("2026-02-29")).toBe(false);
    expect(isDayKey("2026-04-31")).toBe(false);
    expect(isDayKey("2026-13-01")).toBe(false);
    expect(isDayKey("2026-00-10")).toBe(false);
    expect(isDayKey("2026-01-00")).toBe(false);
    expect(isDayKey("2026-1-01")).toBe(false);
    expect(isDayKey("2026-01-01T00:00:00Z")).toBe(false);
    expect(isDayKey("")).toBe(false);
    expect(isDayKey(null)).toBe(false);
    expect(isDayKey(20261125)).toBe(false);
  });
});

describe("day helpers", () => {
  it("daysInMonth knows short months and leap years", () => {
    expect(daysInMonth(2026, 2)).toBe(28);
    expect(daysInMonth(2028, 2)).toBe(29);
    expect(daysInMonth(2100, 2)).toBe(28);
    expect(daysInMonth(2026, 4)).toBe(30);
    expect(daysInMonth(2026, 12)).toBe(31);
  });
  it("dayKey pads", () => {
    expect(dayKey(2026, 3, 5)).toBe("2026-03-05");
  });
  it("istDayKey is the IST calendar day of an instant", () => {
    // 20:00 UTC on the 24th is 01:30 IST on the 25th.
    expect(istDayKey(new Date("2026-11-24T20:00:00.000Z"))).toBe("2026-11-25");
    expect(istDayKey(new Date("2026-11-24T18:29:59.999Z"))).toBe("2026-11-24");
    expect(istDayKey(new Date("2026-11-24T18:30:00.000Z"))).toBe("2026-11-25");
  });
  it("db date round trip is UTC midnight", () => {
    const d = dayKeyToDbDate("2026-11-25");
    expect(d.toISOString()).toBe("2026-11-25T00:00:00.000Z");
    expect(dbDateToDayKey(d)).toBe("2026-11-25");
  });
});

describe("categories and cost method", () => {
  it("isExpenseCategory / isCostMethodSetting", () => {
    expect(isExpenseCategory("stock")).toBe(true);
    expect(isExpenseCategory("gas_power")).toBe(true);
    expect(isExpenseCategory("Stock")).toBe(false);
    expect(isExpenseCategory(5)).toBe(false);
    expect(isCostMethodSetting("AUTO")).toBe(true);
    expect(isCostMethodSetting("SPEND")).toBe(true);
    expect(isCostMethodSetting("auto")).toBe(false);
  });

  it("resolveCostMethod: AUTO and unknown follow the store kind, explicit wins", () => {
    expect(resolveCostMethod("AUTO", "goods")).toBe("ITEM_COST");
    expect(resolveCostMethod("AUTO", "food")).toBe("SPEND");
    expect(resolveCostMethod(null, "goods")).toBe("ITEM_COST");
    expect(resolveCostMethod(undefined, "food")).toBe("SPEND");
    expect(resolveCostMethod("garbage", "food")).toBe("SPEND");
    expect(resolveCostMethod("SPEND", "goods")).toBe("SPEND");
    expect(resolveCostMethod("ITEM_COST", "food")).toBe("ITEM_COST");
  });

  it("categoriesForEntry drops stock only under ITEM_COST", () => {
    expect(categoriesForEntry("ITEM_COST")).not.toContain("stock");
    expect(categoriesForEntry("ITEM_COST")).toHaveLength(EXPENSE_CATEGORIES.length - 1);
    expect(categoriesForEntry("SPEND")).toEqual([...EXPENSE_CATEGORIES]);
  });

  it("labels follow the store kind and the sentence names the way it counted", () => {
    expect(expenseCategoryLabel("stock", "food")).toBe("Ingredients");
    expect(expenseCategoryLabel("stock", "goods")).toBe("Stock bought");
    expect(expenseCategoryLabel("nonsense", "food")).toBe("Other");
    expect(costMethodSentence("ITEM_COST", "goods")).toContain("product");
    expect(costMethodSentence("SPEND", "food")).toContain("Ingredients");
  });
});

describe("expandExpenses", () => {
  it("one-off rows count once, only inside the range (both ends inclusive)", () => {
    const rows = [
      row({ id: "a", spentOn: "2026-11-01" }),
      row({ id: "b", spentOn: "2026-11-30" }),
      row({ id: "c", spentOn: "2026-10-31" }),
      row({ id: "d", spentOn: "2026-12-01" }),
    ];
    const out = expandExpenses(rows, "2026-11-01", "2026-11-30");
    expect(out.map((o) => o.expenseId)).toEqual(["a", "b"]);
    expect(out[0]).toEqual({ expenseId: "a", category: "rent", amountPaise: 100_000, day: "2026-11-01", dropId: null });
  });

  it("carries the drop link through", () => {
    const out = expandExpenses([row({ id: "a", spentOn: "2026-11-05", dropId: "drop1" })], "2026-11-01", "2026-11-30");
    expect(out[0].dropId).toBe("drop1");
  });

  it("a repeating row counts once in every month from its start month", () => {
    const out = expandExpenses(
      [row({ id: "r", spentOn: "2026-01-10", repeatsMonthly: true })],
      "2026-01-01",
      "2026-04-30",
    );
    expect(days(out)).toEqual(["2026-01-10", "2026-02-10", "2026-03-10", "2026-04-10"]);
  });

  it("day 31 lands on the last day of shorter months, Feb 29 in a leap year", () => {
    const r = row({ id: "r", spentOn: "2027-12-31", repeatsMonthly: true });
    expect(days(expandExpenses([r], "2027-12-01", "2028-05-31"))).toEqual([
      "2027-12-31",
      "2028-01-31",
      "2028-02-29",
      "2028-03-31",
      "2028-04-30",
      "2028-05-31",
    ]);
    expect(days(expandExpenses([r], "2028-12-01", "2029-03-31"))).toEqual([
      "2028-12-31",
      "2029-01-31",
      "2029-02-28",
      "2029-03-31",
    ]);
  });

  it("day 30 in February is the 28th, and never counts twice in a month", () => {
    const out = expandExpenses([row({ id: "r", spentOn: "2026-01-30", repeatsMonthly: true })], "2026-01-01", "2026-03-31");
    expect(days(out)).toEqual(["2026-01-30", "2026-02-28", "2026-03-30"]);
  });

  it("endedOn is the last day it still counts", () => {
    const base = { id: "r", spentOn: "2026-01-10", repeatsMonthly: true } as const;
    // Ends after March's 10th: March counts.
    expect(days(expandExpenses([row({ ...base, endedOn: "2026-03-15" })], "2026-01-01", "2026-12-31"))).toEqual([
      "2026-01-10",
      "2026-02-10",
      "2026-03-10",
    ]);
    // Ends on the 10th itself: still counts that day.
    expect(days(expandExpenses([row({ ...base, endedOn: "2026-03-10" })], "2026-01-01", "2026-12-31"))).toEqual([
      "2026-01-10",
      "2026-02-10",
      "2026-03-10",
    ]);
    // Ends before March's 10th: March does not.
    expect(days(expandExpenses([row({ ...base, endedOn: "2026-03-05" })], "2026-01-01", "2026-12-31"))).toEqual([
      "2026-01-10",
      "2026-02-10",
    ]);
  });

  it("a range that starts after spentOn only gets the months inside it", () => {
    const r = row({ id: "r", spentOn: "2026-01-10", repeatsMonthly: true });
    expect(days(expandExpenses([r], "2026-03-01", "2026-04-30"))).toEqual(["2026-03-10", "2026-04-10"]);
    // The 10th of the first month is before the range's first day.
    expect(days(expandExpenses([r], "2026-03-15", "2026-04-30"))).toEqual(["2026-04-10"]);
  });

  it("works across a year boundary when the range starts mid-way", () => {
    const r = row({ id: "r", spentOn: "2025-06-20", repeatsMonthly: true });
    expect(days(expandExpenses([r], "2025-12-01", "2026-02-28"))).toEqual(["2025-12-20", "2026-01-20", "2026-02-20"]);
  });

  it("toDay caps it: a month that has not reached the day yet does not count", () => {
    const r = row({ id: "r", spentOn: "2026-01-10", repeatsMonthly: true });
    expect(days(expandExpenses([r], "2026-04-01", "2026-04-09"))).toEqual([]);
    expect(days(expandExpenses([r], "2026-04-01", "2026-04-10"))).toEqual(["2026-04-10"]);
  });

  it("a repeating row that starts after the range counts nowhere", () => {
    const r = row({ id: "r", spentOn: "2026-06-10", repeatsMonthly: true });
    expect(expandExpenses([r], "2026-01-01", "2026-05-31")).toEqual([]);
  });

  it("from after to is empty", () => {
    expect(expandExpenses([row({ id: "a", spentOn: "2026-11-05" })], "2026-11-30", "2026-11-01")).toEqual([]);
  });

  it("sorts by day, then id", () => {
    const out = expandExpenses(
      [
        row({ id: "z", spentOn: "2026-11-05" }),
        row({ id: "a", spentOn: "2026-11-05" }),
        row({ id: "m", spentOn: "2026-11-02" }),
      ],
      "2026-11-01",
      "2026-11-30",
    );
    expect(out.map((o) => `${o.day}:${o.expenseId}`)).toEqual(["2026-11-02:m", "2026-11-05:a", "2026-11-05:z"]);
  });

  it("keeps each row's amount and category on every occurrence", () => {
    const out = expandExpenses(
      [row({ id: "r", spentOn: "2026-01-10", repeatsMonthly: true, category: "staff", amountPaise: 800_000 })],
      "2026-01-01",
      "2026-02-28",
    );
    expect(out.map((o) => [o.category, o.amountPaise])).toEqual([
      ["staff", 800_000],
      ["staff", 800_000],
    ]);
  });
});
