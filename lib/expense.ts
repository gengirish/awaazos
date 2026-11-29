/**
 * Expenses: money a seller spent running the store. Pure, client-safe and
 * zod-free (the wire schema is lib/expense-schema.ts, the database side
 * lib/expense-server.ts). Plan and reasons in docs/PROFIT_AND_LOSS_PLAN.md.
 *
 * Rules:
 *
 *   1. A short fixed list of categories (`EXPENSE_CATEGORIES`), stored as a
 *      string so adding one is not a migration. Labels follow the store kind:
 *      `stock` reads "Ingredients" for a kitchen, "Stock bought" for goods.
 *   2. Days are IST calendar keys "YYYY-MM-DD" here; the database keeps them as
 *      `@db.Date` (lib/billing-period.ts form). No time of day.
 *   3. A repeating cost is one row, counted once in every IST month from the
 *      month of `spentOn` until `endedOn` (or the end of the asked range), on
 *      the same day of the month, or the month's last day when it is shorter
 *      (`expandExpenses`). Nothing ever writes next month's row: no timers.
 *   4. One way of counting cost of goods per store (`resolveCostMethod`):
 *      ITEM_COST uses each bill line's cost snapshot, SPEND uses what was noted
 *      under `stock`. Never both, so nothing is counted twice. Under ITEM_COST
 *      the `stock` category is not offered for new entries
 *      (`categoriesForEntry`), and old `stock` rows are reported as not counted.
 *   5. MANAGER and OWNER only, like cost price (`canSeeCost` in lib/item-cost.ts).
 *      Never on a public page, never in a log line beyond ids and amounts.
 */

import type { StoreKind } from "@/lib/store-vocabulary";

export const EXPENSE_CATEGORIES = [
  "stock",
  "packaging",
  "gas_power",
  "delivery",
  "ads",
  "rent",
  "staff",
  "fees",
  "other",
] as const;

export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

/** ₹10,00,000: more than a home seller spends on one thing. */
export const MAX_EXPENSE_PAISE = 100_000_000;
export const MAX_EXPENSE_NOTE = 120;

export const COST_METHOD_SETTINGS = ["AUTO", "ITEM_COST", "SPEND"] as const;
export type CostMethodSetting = (typeof COST_METHOD_SETTINGS)[number];
export type CostMethod = Exclude<CostMethodSetting, "AUTO">;

export function isExpenseCategory(x: unknown): x is ExpenseCategory {
  return typeof x === "string" && (EXPENSE_CATEGORIES as readonly string[]).includes(x);
}

export function isCostMethodSetting(x: unknown): x is CostMethodSetting {
  return typeof x === "string" && (COST_METHOD_SETTINGS as readonly string[]).includes(x);
}

/** Rule 4: AUTO (or anything unknown) is ITEM_COST for goods, SPEND for kitchens. */
export function resolveCostMethod(setting: string | null | undefined, kind: StoreKind): CostMethod {
  if (setting === "ITEM_COST" || setting === "SPEND") return setting;
  return kind === "goods" ? "ITEM_COST" : "SPEND";
}

/** Seller-facing name of a category (rule 1). */
export function expenseCategoryLabel(category: string, kind: StoreKind): string {
  switch (category) {
    case "stock":
      return kind === "goods" ? "Stock bought" : "Ingredients";
    case "packaging":
      return "Packaging";
    case "gas_power":
      return "Gas and electricity";
    case "delivery":
      return "Delivery";
    case "ads":
      return "Ads and promotion";
    case "rent":
      return "Rent";
    case "staff":
      return "Helpers and wages";
    case "fees":
      return "App and payment fees";
    default:
      return "Other";
  }
}

/** Categories offered when adding an expense (rule 4). */
export function categoriesForEntry(method: CostMethod): ExpenseCategory[] {
  return method === "ITEM_COST" ? EXPENSE_CATEGORIES.filter((c) => c !== "stock") : [...EXPENSE_CATEGORIES];
}

/** One sentence for the Profit tab saying which way cost of goods was counted. */
export function costMethodSentence(method: CostMethod, kind: StoreKind): string {
  const item = kind === "goods" ? "product" : "dish";
  return method === "ITEM_COST"
    ? `Cost of what you sold comes from the cost price on each ${item}.`
    : `Cost of what you sold is what you noted under ${expenseCategoryLabel("stock", kind)}.`;
}

// ─── Day keys (rule 2) ──────────────────────────────────────────────

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

export function isDayKey(s: unknown): s is string {
  if (typeof s !== "string" || !DAY_KEY.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

/** Days in month `m` (1–12) of year `y`. */
export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function dayKey(y: number, m: number, d: number): string {
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/** The IST calendar day of an instant, as "YYYY-MM-DD". */
export function istDayKey(at: Date = new Date()): string {
  return new Date(at.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** A `@db.Date` value (UTC midnight of the stored day) as its "YYYY-MM-DD" key. */
export function dbDateToDayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** The `@db.Date` value for a day key (UTC midnight, how Prisma stores a date). */
export function dayKeyToDbDate(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`);
}

// ─── Repeating costs (rule 3) ───────────────────────────────────────

export type ExpenseRowForExpand = {
  id: string;
  category: string;
  amountPaise: number;
  spentOn: string; // day key
  repeatsMonthly: boolean;
  endedOn: string | null; // day key
  dropId?: string | null;
};

export type ExpenseOccurrence = {
  expenseId: string;
  category: string;
  amountPaise: number;
  day: string; // day key the cost counts on
  dropId: string | null;
};

/**
 * Every time an expense counts between `fromDay` and `toDay` (both inclusive
 * day keys). The caller caps `toDay` at today, so a repeating cost never
 * counts in a month that hasn't reached its day yet. Sorted by day, then id.
 */
export function expandExpenses(
  rows: readonly ExpenseRowForExpand[],
  fromDay: string,
  toDay: string,
): ExpenseOccurrence[] {
  const out: ExpenseOccurrence[] = [];
  if (fromDay > toDay) return out;

  for (const r of rows) {
    const base = { expenseId: r.id, category: r.category, amountPaise: r.amountPaise, dropId: r.dropId ?? null };
    if (!r.repeatsMonthly) {
      if (r.spentOn >= fromDay && r.spentOn <= toDay) out.push({ ...base, day: r.spentOn });
      continue;
    }

    const last = r.endedOn && r.endedOn < toDay ? r.endedOn : toDay;
    const [sy, sm, sd] = r.spentOn.split("-").map(Number);
    const [fy, fm] = fromDay.split("-").map(Number);
    const [ly, lm] = last.split("-").map(Number);

    // Start at whichever is later: the cost's first month or the range's.
    let y = sy;
    let m = sm;
    if (fy * 12 + fm > sy * 12 + sm) {
      y = fy;
      m = fm;
    }
    while (y * 12 + m <= ly * 12 + lm) {
      const day = dayKey(y, m, Math.min(sd, daysInMonth(y, m)));
      if (day >= r.spentOn && day >= fromDay && day <= last) out.push({ ...base, day });
      m += 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
    }
  }

  out.sort((a, b) => (a.day === b.day ? a.expenseId.localeCompare(b.expenseId) : a.day < b.day ? -1 : 1));
  return out;
}

// ─── Wire shape ─────────────────────────────────────────────────────

/** What `/api/expenses` returns and the Profit tab renders. Days are day keys. */
export type ExpenseDto = {
  id: string;
  amountPaise: number;
  category: string;
  spentOn: string;
  note: string | null;
  dropId: string | null;
  repeatsMonthly: boolean;
  endedOn: string | null;
};
