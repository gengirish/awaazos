import { describe, expect, it } from "vitest";

import { computeProfit, EMPTY_SALES, resolveProfitPeriod } from "@/lib/profit";
import { buildProfitCsv, csvRupees, csvText } from "@/lib/profit-csv";

describe("csvRupees", () => {
  it("builds two decimals from paise", () => {
    expect(csvRupees(0)).toBe("0.00");
    expect(csvRupees(5)).toBe("0.05");
    expect(csvRupees(123456)).toBe("1234.56");
    expect(csvRupees(-1050)).toBe("-10.50");
  });
  it("refuses a fraction", () => {
    expect(() => csvRupees(1.5)).toThrow();
  });
});

describe("csvText", () => {
  it("guards formulas and quotes specials", () => {
    expect(csvText("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvText("+91")).toBe("'+91");
    expect(csvText("-x")).toBe("'-x");
    expect(csvText("@a")).toBe("'@a");
    expect(csvText('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvText("plain")).toBe("plain");
  });
});

describe("buildProfitCsv", () => {
  it("writes summary, expenses, sales and stock blocks", () => {
    const summary = computeProfit({
      costMethod: "ITEM_COST",
      sales: { ...EMPTY_SALES, billCount: 2, goodsPaise: 100000, itemCostPaise: 40000, taxPaise: 500 },
      expenses: [{ category: "packaging", amountPaise: 2500 }],
      planChargesPaise: 0,
    });
    const csv = buildProfitCsv({
      storeName: "=Evil, Store",
      kind: "goods",
      period: resolveProfitPeriod("2026-10", "2026-11-25"),
      summary,
      occurrences: [{ expenseId: "e1", category: "packaging", amountPaise: 2500, day: "2026-10-03", dropId: null }],
      notes: new Map([["e1", "boxes"]]),
      salesByDay: [{ day: "2026-10-03", billCount: 2, goodsPaise: 100000, deliveryFeesPaise: 0 }],
      stockTable: [
        { key: "a", name: "Kurti", variantLabel: "M", boughtQty: 5, boughtPaise: 100000, soldQty: 2, soldPaise: 100000, profitPaise: 60000, left: 3, valuePaise: 60000 },
      ],
      brandName: "Brand",
    });
    expect(csv).toContain("\"'=Evil, Store\"");
    expect(csv).toContain("What you kept,575.00");
    expect(csv).toContain("2026-10-03,Packaging,boxes,25.00");
    expect(csv).toContain("2026-10-03,2,1000.00,0.00");
    expect(csv).toContain("Kurti,M,5,1000.00,2,1000.00,600.00,3,600.00");
    expect(csv.endsWith("\r\n")).toBe(true);
  });
});
