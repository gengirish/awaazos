/**
 * Profit and loss: what a seller kept from what she sold. Pure and client-safe;
 * the queries are in lib/profit-server.ts. Plan and reasons in
 * docs/PROFIT_AND_LOSS_PLAN.md (decisions 1–10).
 *
 * Rules:
 *
 *   1. Derived on read, never stored. The page sums bills and expenses for the
 *      asked IST period on render; nothing is written when a month ends.
 *   2. Money in is what buyers paid for the goods: Σ (line total − line
 *      discount) over billable bills (`billableTxnWhere`: no samples, counter
 *      sales, storefront orders only once paid), plus delivery fees collected
 *      as their own line. Tax collected is not money in: it is reported under
 *      "not counted", because it belongs to the government.
 *   3. Cost of goods is counted one way per store (lib/expense.ts rule 4):
 *      ITEM_COST = Σ OrderItem.costInPaise × qty (gift lines included: a gift
 *      costs money and earns none); units without a cost are left out and
 *      counted, never treated as 0. SPEND = what was noted under `stock`.
 *   4. Running costs are every other expense category, plus what the store
 *      paid for its AwaazDo plan (under `fees`, filled in from our own
 *      subscription records). Under ITEM_COST, `stock` expenses are reported
 *      as not counted, never added.
 *   5. Kept = money in − cost of goods − running costs. It may be negative.
 *      `keptPercent` is a whole percent of money in, null when nothing came in.
 *   6. A pre-order's own figure (`dropKept`) uses the same rules over that
 *      drop's bills and the expenses linked to it.
 */

import type { CostMethod, ExpenseCategory, ExpenseOccurrence } from "@/lib/expense";
import { EXPENSE_CATEGORIES, dayKey, daysInMonth, isDayKey } from "@/lib/expense";

/** Sums over the billable bill lines of a period (or of one drop). */
export type SalesTotals = {
  billCount: number;
  /** Σ (OrderItem.totalPaise − OrderItem.discountPaise). */
  goodsPaise: number;
  /** Σ Transaction.deliveryFeePaise. */
  deliveryFeesPaise: number;
  /** Σ Transaction.taxPaise: collected for the government, not money in. */
  taxPaise: number;
  /** Σ qty over every line, gift lines included. */
  unitsSold: number;
  /** Σ costInPaise × qty over lines that have a cost. */
  itemCostPaise: number;
  /** Σ qty over lines whose costInPaise is null. */
  unitsWithoutCost: number;
};

export const EMPTY_SALES: SalesTotals = {
  billCount: 0,
  goodsPaise: 0,
  deliveryFeesPaise: 0,
  taxPaise: 0,
  unitsSold: 0,
  itemCostPaise: 0,
  unitsWithoutCost: 0,
};

export type RunningCostRow = { category: ExpenseCategory; amountPaise: number };

export type ProfitSummary = {
  costMethod: CostMethod;
  billCount: number;
  goodsPaise: number;
  deliveryFeesPaise: number;
  moneyInPaise: number;
  costOfGoodsPaise: number;
  grossProfitPaise: number;
  /** By category in EXPENSE_CATEGORIES order, `stock` never here, zero rows left out. */
  runningCosts: RunningCostRow[];
  runningCostsPaise: number;
  /** Part of the `fees` row that is the AwaazDo plan (shown as its own line under it). */
  planChargesPaise: number;
  keptPaise: number;
  keptPercent: number | null;
  unitsSold: number;
  /** ITEM_COST only: units sold with no cost price (0 under SPEND). */
  unitsWithoutCost: number;
  notCounted: {
    taxPaise: number;
    /** ITEM_COST only: `stock` expenses noted in the period, not added (rule 4). */
    stockSpendPaise: number;
  };
  /** Expense entries counted in the period (occurrences, plan charges not included). */
  expenseCount: number;
};

function sumStock(expenses: readonly Pick<ExpenseOccurrence, "category" | "amountPaise">[]): number {
  let s = 0;
  for (const e of expenses) if (e.category === "stock") s += e.amountPaise;
  return s;
}

export function wholePercent(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return Math.round((part * 100) / whole);
}

export function computeProfit(input: {
  costMethod: CostMethod;
  sales: SalesTotals;
  expenses: readonly Pick<ExpenseOccurrence, "category" | "amountPaise">[];
  planChargesPaise: number;
}): ProfitSummary {
  const { costMethod, sales, expenses, planChargesPaise } = input;
  const moneyInPaise = sales.goodsPaise + sales.deliveryFeesPaise;
  const stockSpend = sumStock(expenses);
  const costOfGoodsPaise = costMethod === "ITEM_COST" ? sales.itemCostPaise : stockSpend;

  const byCategory = new Map<ExpenseCategory, number>();
  for (const e of expenses) {
    if (e.category === "stock") continue;
    const cat = (EXPENSE_CATEGORIES as readonly string[]).includes(e.category)
      ? (e.category as ExpenseCategory)
      : "other";
    byCategory.set(cat, (byCategory.get(cat) ?? 0) + e.amountPaise);
  }
  if (planChargesPaise > 0) byCategory.set("fees", (byCategory.get("fees") ?? 0) + planChargesPaise);

  const runningCosts: RunningCostRow[] = [];
  let runningCostsPaise = 0;
  for (const category of EXPENSE_CATEGORIES) {
    const amountPaise = byCategory.get(category) ?? 0;
    if (category === "stock" || amountPaise === 0) continue;
    runningCosts.push({ category, amountPaise });
    runningCostsPaise += amountPaise;
  }

  const grossProfitPaise = moneyInPaise - costOfGoodsPaise;
  const keptPaise = grossProfitPaise - runningCostsPaise;

  return {
    costMethod,
    billCount: sales.billCount,
    goodsPaise: sales.goodsPaise,
    deliveryFeesPaise: sales.deliveryFeesPaise,
    moneyInPaise,
    costOfGoodsPaise,
    grossProfitPaise,
    runningCosts,
    runningCostsPaise,
    planChargesPaise,
    keptPaise,
    keptPercent: wholePercent(keptPaise, moneyInPaise),
    unitsSold: sales.unitsSold,
    unitsWithoutCost: costMethod === "ITEM_COST" ? sales.unitsWithoutCost : 0,
    notCounted: {
      taxPaise: sales.taxPaise,
      stockSpendPaise: costMethod === "ITEM_COST" ? stockSpend : 0,
    },
    expenseCount: expenses.length,
  };
}

export type DropKept = {
  moneyInPaise: number;
  /** Cost of goods (item costs or linked stock spend) plus linked running costs. */
  spentPaise: number;
  keptPaise: number;
  keptPercent: number | null;
  unitsWithoutCost: number;
  /** Linked expenses counted (stock ones under ITEM_COST are not). */
  linkedCount: number;
};

/** Rule 6: one pre-order's money in, what was spent on it, and what was kept. */
export function dropKept(input: {
  costMethod: CostMethod;
  sales: SalesTotals;
  linkedExpenses: readonly Pick<ExpenseOccurrence, "category" | "amountPaise">[];
}): DropKept {
  const { costMethod, sales, linkedExpenses } = input;
  const moneyInPaise = sales.goodsPaise + sales.deliveryFeesPaise;
  let spentPaise = costMethod === "ITEM_COST" ? sales.itemCostPaise : 0;
  let linkedCount = 0;
  for (const e of linkedExpenses) {
    if (e.category === "stock" && costMethod === "ITEM_COST") continue;
    spentPaise += e.amountPaise;
    linkedCount += 1;
  }
  const keptPaise = moneyInPaise - spentPaise;
  return {
    moneyInPaise,
    spentPaise,
    keptPaise,
    keptPercent: wholePercent(keptPaise, moneyInPaise),
    unitsWithoutCost: costMethod === "ITEM_COST" ? sales.unitsWithoutCost : 0,
    linkedCount,
  };
}

// ─── Periods ────────────────────────────────────────────────────────

export type ProfitPeriodKey = "this-month" | "last-month" | "all" | `${number}-${number}`;

export type ProfitPeriod = {
  /** What `?period=` carries: "this-month", "last-month", "all" or "YYYY-MM". */
  key: string;
  fromDay: string;
  /** Inclusive, never after today. */
  toDay: string;
  label: string;
};

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export function monthLabel(y: number, m: number): string {
  return `${MONTHS[m - 1]} ${y}`;
}

/** The first day anything can be on record ("All time" starts here). */
export const ALL_TIME_FROM = "2020-01-01";

/**
 * `?period=` → an IST day range. Unknown or future values fall back to this
 * month. `todayKey` is `istDayKey(now)`.
 */
export function resolveProfitPeriod(raw: string | null | undefined, todayKey: string): ProfitPeriod {
  const [ty, tm] = todayKey.split("-").map(Number);
  const thisMonth: ProfitPeriod = {
    key: "this-month",
    fromDay: dayKey(ty, tm, 1),
    toDay: todayKey,
    label: monthLabel(ty, tm),
  };
  if (!raw || raw === "this-month") return thisMonth;
  if (raw === "all") return { key: "all", fromDay: ALL_TIME_FROM, toDay: todayKey, label: "All time" };
  if (raw === "last-month") {
    const y = tm === 1 ? ty - 1 : ty;
    const m = tm === 1 ? 12 : tm - 1;
    return { key: "last-month", fromDay: dayKey(y, m, 1), toDay: dayKey(y, m, daysInMonth(y, m)), label: monthLabel(y, m) };
  }
  const match = /^(\d{4})-(\d{2})$/.exec(raw);
  if (match) {
    const y = Number(match[1]);
    const m = Number(match[2]);
    const first = dayKey(y, m, 1);
    if (m >= 1 && m <= 12 && isDayKey(first) && first >= ALL_TIME_FROM && first <= todayKey) {
      const end = dayKey(y, m, daysInMonth(y, m));
      return { key: raw, fromDay: first, toDay: end < todayKey ? end : todayKey, label: monthLabel(y, m) };
    }
  }
  return thisMonth;
}

/** The last `count` months, newest first, as `{ key: "YYYY-MM", label }` (the month picker). */
export function recentMonths(todayKey: string, count = 12): { key: string; label: string }[] {
  let [y, m] = todayKey.split("-").map(Number);
  const out: { key: string; label: string }[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push({ key: `${y}-${m < 10 ? `0${m}` : m}`, label: monthLabel(y, m) });
    m -= 1;
    if (m === 0) {
      m = 12;
      y -= 1;
    }
  }
  return out;
}

/** 00:00 IST of a day key, as an instant (lower bound for createdAt / paidAt). */
export function istDayStartInstant(key: string): Date {
  return new Date(`${key}T00:00:00.000+05:30`);
}

/** The last millisecond of a day key in IST (inclusive upper bound). */
export function istDayEndInstant(key: string): Date {
  return new Date(istDayStartInstant(key).getTime() + 24 * 60 * 60_000 - 1);
}

/** One pre-order on the Profit tab and on /drops (lib/drop-profit-server.ts). */
export type DropProfitRow = DropKept & {
  dropId: string;
  title: string;
  /** The drop's IST cooking day, "YYYY-MM-DD". */
  dateKey: string;
  billCount: number;
};
