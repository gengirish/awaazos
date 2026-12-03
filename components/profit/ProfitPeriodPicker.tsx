import Link from "next/link";

import { recentMonths } from "@/lib/profit";
import { cn } from "@/lib/utils";

const PRESETS = [
  { key: "this-month", label: "This month" },
  { key: "last-month", label: "Last month" },
  { key: "all", label: "All time" },
] as const;

const pill = (active: boolean) =>
  cn(
    "inline-flex min-h-11 items-center justify-center rounded-full px-4 text-sm transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
    active ? "bg-primary font-semibold text-primary-foreground" : "bg-muted font-medium text-muted-foreground hover:bg-muted/80",
  );

/**
 * This month / Last month / All time as links, plus a month list as a plain GET
 * form (no client JS). The current choice carries `aria-current="page"`.
 */
export function ProfitPeriodPicker({ periodKey, todayKey }: { periodKey: string; todayKey: string }) {
  const months = recentMonths(todayKey, 12);
  const monthValue = /^\d{4}-\d{2}$/.test(periodKey) ? periodKey : "";
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      {PRESETS.map((p) => (
        <Link
          key={p.key}
          href={`/analytics?tab=profit&period=${p.key}`}
          aria-current={periodKey === p.key ? "page" : undefined}
          className={pill(periodKey === p.key)}
        >
          {p.label}
        </Link>
      ))}
      <form method="get" action="/analytics" className="flex items-center gap-2">
        <input type="hidden" name="tab" value="profit" />
        <label htmlFor="profit-month" className="sr-only">
          Pick a month
        </label>
        <select
          id="profit-month"
          name="period"
          defaultValue={monthValue}
          className="min-h-11 rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="" disabled>
            Pick a month
          </option>
          {months.map((m) => (
            <option key={m.key} value={m.key}>
              {m.label}
            </option>
          ))}
        </select>
        <button
          type="submit"
          className="inline-flex min-h-11 items-center rounded-md border border-input bg-background px-4 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          Show
        </button>
      </form>
    </div>
  );
}
