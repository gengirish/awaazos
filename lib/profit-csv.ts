/**
 * The Profit tab as one CSV, for the seller's CA (docs/PROFIT_AND_LOSS_PLAN.md,
 * phase 2). Pure: lib/profit-server.ts loads the data, the export route sends
 * the text. No buyer data in it: only totals, her own expenses and her items.
 *
 * Amounts are rupees with two decimals built from integer paise (no floats).
 * Text cells are escaped and guarded against spreadsheet formula injection:
 * one that starts with = + - @ (or a tab / CR) gets a leading apostrophe.
 */

import { type ExpenseOccurrence, expenseCategoryLabel } from "@/lib/expense";
import type { ProfitPeriod, ProfitSummary } from "@/lib/profit";
import type { StockTableRow } from "@/lib/profit-server";
import type { StoreKind } from "@/lib/store-vocabulary";

/** "-1234.50" from integer paise, no grouping, no floats. */
export function csvRupees(paise: number): string {
  if (!Number.isInteger(paise)) throw new Error("paise must be an integer");
  const abs = Math.abs(paise);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  return `${paise < 0 ? "-" : ""}${whole}.${frac < 10 ? "0" : ""}${frac}`;
}

/** A text cell: formula-guarded, quoted when it holds a comma, quote or line break. */
export function csvText(value: string): string {
  let s = value;
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const row = (cells: string[]): string => cells.join(",");

export type ProfitCsvInput = {
  storeName: string;
  kind: StoreKind;
  period: ProfitPeriod;
  summary: ProfitSummary;
  occurrences: readonly ExpenseOccurrence[];
  /** Notes by expense id (the occurrence carries none). */
  notes: ReadonlyMap<string, string | null>;
  salesByDay: readonly { day: string; billCount: number; goodsPaise: number; deliveryFeesPaise: number }[];
  stockTable: readonly StockTableRow[] | null;
  /** The product's name in the header line. */
  brandName: string;
};

export function buildProfitCsv(input: ProfitCsvInput): string {
  const { summary: s, kind } = input;
  const lines: string[] = [];
  const money = csvRupees;

  lines.push(row([csvText(`${input.brandName} profit and loss`), csvText(input.storeName)]));
  lines.push(row(["Period", csvText(input.period.label), input.period.fromDay, input.period.toDay]));
  lines.push(row(["Amounts in rupees"]));
  lines.push("");

  lines.push("Summary");
  lines.push(row(["Goods sold, net of discounts", money(s.goodsPaise)]));
  lines.push(row(["Delivery charges collected", money(s.deliveryFeesPaise)]));
  lines.push(row(["Money in", money(s.moneyInPaise)]));
  lines.push(row(["Cost of what you sold", money(s.costOfGoodsPaise)]));
  for (const r of s.runningCosts) lines.push(row([csvText(expenseCategoryLabel(r.category, kind)), money(r.amountPaise)]));
  if (s.planChargesPaise > 0) lines.push(row([csvText(`of which ${input.brandName} plan`), money(s.planChargesPaise)]));
  lines.push(row(["Running costs", money(s.runningCostsPaise)]));
  lines.push(row(["What you kept", money(s.keptPaise)]));
  lines.push(row(["Kept as percent of money in", s.keptPercent === null ? "" : String(s.keptPercent)]));
  lines.push(row(["Cost counted from", s.costMethod === "ITEM_COST" ? "Cost price on each item" : "Spend you noted"]));
  lines.push(row(["Not counted: tax collected", money(s.notCounted.taxPaise)]));
  lines.push(row(["Not counted: units sold without a cost", String(s.unitsWithoutCost)]));
  lines.push(row(["Not counted: stock spend noted", money(s.notCounted.stockSpendPaise)]));
  lines.push("");

  lines.push("Expenses");
  lines.push(row(["Day", "Category", "Note", "Amount"]));
  for (const o of input.occurrences) {
    lines.push(row([o.day, csvText(expenseCategoryLabel(o.category, kind)), csvText(input.notes.get(o.expenseId) ?? ""), money(o.amountPaise)]));
  }
  if (s.planChargesPaise > 0) lines.push(row(["", csvText(expenseCategoryLabel("fees", kind)), csvText(`${input.brandName} plan`), money(s.planChargesPaise)]));
  lines.push("");

  lines.push("Sales by day");
  lines.push(row(["Day", "Bills", "Goods sold, net of discounts", "Delivery charges"]));
  for (const d of input.salesByDay) {
    lines.push(row([d.day, String(d.billCount), money(d.goodsPaise), money(d.deliveryFeesPaise)]));
  }

  if (input.stockTable && input.stockTable.length > 0) {
    lines.push("");
    lines.push("Stock");
    lines.push(row(["Item", "Size", "Bought", "Bought cost", "Sold", "Sold money", "Profit", "Left now", "Value at current cost"]));
    for (const r of input.stockTable) {
      lines.push(
        row([
          csvText(r.name),
          csvText(r.variantLabel ?? ""),
          String(r.boughtQty),
          money(r.boughtPaise),
          String(r.soldQty),
          money(r.soldPaise),
          r.profitPaise === null ? "" : money(r.profitPaise),
          r.left === null ? "" : String(r.left),
          r.valuePaise === null ? "" : money(r.valuePaise),
        ]),
      );
    }
  }
  return `${lines.join("\r\n")}\r\n`;
}
