import { describe, expect, it } from "vitest";

import {
  ALL_TIME_FROM,
  EMPTY_SALES,
  type SalesTotals,
  computeProfit,
  dropKept,
  istDayEndInstant,
  istDayStartInstant,
  monthLabel,
  recentMonths,
  resolveProfitPeriod,
  wholePercent,
} from "@/lib/profit";

const sales = (over: Partial<SalesTotals> = {}): SalesTotals => ({
  ...EMPTY_SALES,
  billCount: 12,
  goodsPaise: 4_200_000,
  deliveryFeesPaise: 50_000,
  taxPaise: 118_000,
  unitsSold: 44,
  itemCostPaise: 1_840_000,
  unitsWithoutCost: 3,
  ...over,
});

const EXPENSES = [
  { category: "stock", amountPaise: 300_000 },
  { category: "packaging", amountPaise: 200_000 },
  { category: "gas_power", amountPaise: 100_000 },
];

describe("computeProfit", () => {
  it("ITEM_COST: cost of goods is the bill-line costs; stock spend is reported, never added", () => {
    const p = computeProfit({ costMethod: "ITEM_COST", sales: sales(), expenses: EXPENSES, planChargesPaise: 0 });
    expect(p.moneyInPaise).toBe(4_250_000);
    expect(p.costOfGoodsPaise).toBe(1_840_000);
    expect(p.grossProfitPaise).toBe(2_410_000);
    expect(p.runningCosts).toEqual([
      { category: "packaging", amountPaise: 200_000 },
      { category: "gas_power", amountPaise: 100_000 },
    ]);
    expect(p.runningCostsPaise).toBe(300_000);
    expect(p.keptPaise).toBe(2_110_000);
    expect(p.keptPercent).toBe(50);
    expect(p.unitsWithoutCost).toBe(3);
    expect(p.notCounted).toEqual({ taxPaise: 118_000, stockSpendPaise: 300_000 });
    expect(p.expenseCount).toBe(3);
  });

  it("SPEND: cost of goods is the stock category; item costs and missing costs are ignored", () => {
    const p = computeProfit({ costMethod: "SPEND", sales: sales(), expenses: EXPENSES, planChargesPaise: 0 });
    expect(p.costOfGoodsPaise).toBe(300_000);
    expect(p.grossProfitPaise).toBe(3_950_000);
    expect(p.keptPaise).toBe(3_650_000);
    expect(p.unitsWithoutCost).toBe(0);
    expect(p.notCounted.stockSpendPaise).toBe(0);
    expect(p.runningCosts.map((r) => r.category)).not.toContain("stock");
  });

  it("the plan charge joins the fees row and is also reported on its own", () => {
    const p = computeProfit({
      costMethod: "ITEM_COST",
      sales: sales(),
      expenses: [{ category: "fees", amountPaise: 10_000 }],
      planChargesPaise: 64_900,
    });
    expect(p.runningCosts).toEqual([{ category: "fees", amountPaise: 74_900 }]);
    expect(p.planChargesPaise).toBe(64_900);
    expect(p.runningCostsPaise).toBe(74_900);
  });

  it("a plan charge alone makes a fees row; no charge makes none", () => {
    const withCharge = computeProfit({ costMethod: "SPEND", sales: sales(), expenses: [], planChargesPaise: 64_900 });
    expect(withCharge.runningCosts).toEqual([{ category: "fees", amountPaise: 64_900 }]);
    const without = computeProfit({ costMethod: "SPEND", sales: sales(), expenses: [], planChargesPaise: 0 });
    expect(without.runningCosts).toEqual([]);
  });

  it("running costs come out in category order, and an unknown category counts as other", () => {
    const p = computeProfit({
      costMethod: "SPEND",
      sales: sales(),
      expenses: [
        { category: "rent", amountPaise: 500 },
        { category: "delivery", amountPaise: 200 },
        { category: "mystery", amountPaise: 50 },
        { category: "other", amountPaise: 25 },
      ],
      planChargesPaise: 0,
    });
    expect(p.runningCosts).toEqual([
      { category: "delivery", amountPaise: 200 },
      { category: "rent", amountPaise: 500 },
      { category: "other", amountPaise: 75 },
    ]);
  });

  it("kept can be negative and the percent follows", () => {
    const p = computeProfit({
      costMethod: "SPEND",
      sales: sales({ goodsPaise: 100_000, deliveryFeesPaise: 0 }),
      expenses: [{ category: "rent", amountPaise: 500_000 }],
      planChargesPaise: 0,
    });
    expect(p.keptPaise).toBe(-400_000);
    expect(p.keptPercent).toBe(-400);
  });

  it("nothing came in: keptPercent is null, never NaN or Infinity", () => {
    const p = computeProfit({
      costMethod: "ITEM_COST",
      sales: EMPTY_SALES,
      expenses: [{ category: "rent", amountPaise: 1000 }],
      planChargesPaise: 0,
    });
    expect(p.moneyInPaise).toBe(0);
    expect(p.keptPaise).toBe(-1000);
    expect(p.keptPercent).toBeNull();
  });

  it("an empty period is all zeros", () => {
    const p = computeProfit({ costMethod: "ITEM_COST", sales: EMPTY_SALES, expenses: [], planChargesPaise: 0 });
    expect(p.keptPaise).toBe(0);
    expect(p.runningCosts).toEqual([]);
    expect(p.expenseCount).toBe(0);
  });

  it("goods and delivery fees are separate lines that add to money in; tax is never money in", () => {
    const p = computeProfit({ costMethod: "SPEND", sales: sales(), expenses: [], planChargesPaise: 0 });
    expect(p.goodsPaise + p.deliveryFeesPaise).toBe(p.moneyInPaise);
    expect(p.notCounted.taxPaise).toBe(118_000);
  });
});

describe("wholePercent", () => {
  it("rounds to a whole percent and is null on zero or negative whole", () => {
    expect(wholePercent(1, 3)).toBe(33);
    expect(wholePercent(2, 3)).toBe(67);
    expect(wholePercent(5, 0)).toBeNull();
    expect(wholePercent(5, -10)).toBeNull();
  });
});

describe("dropKept", () => {
  const dropSales = sales({ goodsPaise: 100_000, deliveryFeesPaise: 10_000, itemCostPaise: 40_000, unitsWithoutCost: 2 });
  const linked = [
    { category: "stock", amountPaise: 30_000 },
    { category: "packaging", amountPaise: 5_000 },
  ];

  it("ITEM_COST: item costs plus linked running costs; linked stock is not counted", () => {
    const k = dropKept({ costMethod: "ITEM_COST", sales: dropSales, linkedExpenses: linked });
    expect(k.moneyInPaise).toBe(110_000);
    expect(k.spentPaise).toBe(45_000);
    expect(k.keptPaise).toBe(65_000);
    expect(k.keptPercent).toBe(59);
    expect(k.linkedCount).toBe(1);
    expect(k.unitsWithoutCost).toBe(2);
  });

  it("SPEND: linked stock counts, item costs do not", () => {
    const k = dropKept({ costMethod: "SPEND", sales: dropSales, linkedExpenses: linked });
    expect(k.spentPaise).toBe(35_000);
    expect(k.keptPaise).toBe(75_000);
    expect(k.linkedCount).toBe(2);
    expect(k.unitsWithoutCost).toBe(0);
  });

  it("a drop with no sales and no expenses is zero with a null percent", () => {
    const k = dropKept({ costMethod: "SPEND", sales: EMPTY_SALES, linkedExpenses: [] });
    expect(k).toMatchObject({ moneyInPaise: 0, spentPaise: 0, keptPaise: 0, keptPercent: null, linkedCount: 0 });
  });

  it("spending more than came in is a negative kept", () => {
    const k = dropKept({
      costMethod: "SPEND",
      sales: sales({ goodsPaise: 10_000, deliveryFeesPaise: 0 }),
      linkedExpenses: [{ category: "stock", amountPaise: 25_000 }],
    });
    expect(k.keptPaise).toBe(-15_000);
    expect(k.keptPercent).toBe(-150);
  });
});

describe("resolveProfitPeriod", () => {
  const today = "2026-11-25";

  it("this month runs from the 1st to today", () => {
    for (const raw of [null, undefined, "", "this-month"]) {
      expect(resolveProfitPeriod(raw, today)).toEqual({
        key: "this-month",
        fromDay: "2026-11-01",
        toDay: "2026-11-25",
        label: "November 2026",
      });
    }
  });

  it("last month is the whole previous month", () => {
    expect(resolveProfitPeriod("last-month", today)).toEqual({
      key: "last-month",
      fromDay: "2026-10-01",
      toDay: "2026-10-31",
      label: "October 2026",
    });
  });

  it("last month in January is December of the year before", () => {
    expect(resolveProfitPeriod("last-month", "2026-01-10")).toEqual({
      key: "last-month",
      fromDay: "2025-12-01",
      toDay: "2025-12-31",
      label: "December 2025",
    });
  });

  it("last month knows a short February", () => {
    const p = resolveProfitPeriod("last-month", "2026-03-02");
    expect(p.fromDay).toBe("2026-02-01");
    expect(p.toDay).toBe("2026-02-28");
    expect(resolveProfitPeriod("last-month", "2028-03-02").toDay).toBe("2028-02-29");
  });

  it("a named month is whole when past, capped at today when current", () => {
    expect(resolveProfitPeriod("2026-10", today)).toMatchObject({ key: "2026-10", fromDay: "2026-10-01", toDay: "2026-10-31" });
    expect(resolveProfitPeriod("2026-11", today)).toMatchObject({ key: "2026-11", fromDay: "2026-11-01", toDay: "2026-11-25" });
    expect(resolveProfitPeriod("2026-02", today).toDay).toBe("2026-02-28");
  });

  it("a future month falls back to this month", () => {
    expect(resolveProfitPeriod("2026-12", today).key).toBe("this-month");
    expect(resolveProfitPeriod("2027-01", today).key).toBe("this-month");
  });

  it("a month before records begin falls back to this month", () => {
    expect(resolveProfitPeriod("2019-12", today).key).toBe("this-month");
    expect(resolveProfitPeriod("2020-01", today).fromDay).toBe("2020-01-01");
  });

  it("garbage falls back to this month", () => {
    for (const raw of ["xyz", "2026-13", "2026-00", "2026-1", "2026-11-05", "all-time", "LAST-MONTH", "2026/11", "<script>"]) {
      expect(resolveProfitPeriod(raw, today).key, raw).toBe("this-month");
    }
  });

  it("all time runs from the first day on record to today", () => {
    expect(resolveProfitPeriod("all", today)).toEqual({
      key: "all",
      fromDay: ALL_TIME_FROM,
      toDay: today,
      label: "All time",
    });
  });
});

describe("recentMonths", () => {
  it("lists newest first, with labels", () => {
    expect(recentMonths("2026-11-25", 3)).toEqual([
      { key: "2026-11", label: "November 2026" },
      { key: "2026-10", label: "October 2026" },
      { key: "2026-09", label: "September 2026" },
    ]);
  });
  it("crosses a year boundary", () => {
    expect(recentMonths("2026-02-10", 4).map((m) => m.key)).toEqual(["2026-02", "2026-01", "2025-12", "2025-11"]);
  });
  it("defaults to twelve", () => {
    const m = recentMonths("2026-06-01");
    expect(m).toHaveLength(12);
    expect(m[11].key).toBe("2025-07");
  });
  it("monthLabel", () => {
    expect(monthLabel(2026, 1)).toBe("January 2026");
  });
});

describe("IST day instants", () => {
  it("start is 00:00 IST, end is the last millisecond of that IST day", () => {
    expect(istDayStartInstant("2026-11-25").toISOString()).toBe("2026-11-24T18:30:00.000Z");
    expect(istDayEndInstant("2026-11-25").toISOString()).toBe("2026-11-25T18:29:59.999Z");
  });
  it("consecutive days tile with no gap or overlap", () => {
    const end = istDayEndInstant("2026-02-28").getTime();
    expect(istDayStartInstant("2026-03-01").getTime() - end).toBe(1);
  });
});
