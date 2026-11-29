import { formatINR } from "@/lib/currency";
import type { BestEarnerRow } from "@/lib/profit-server";

export function BestEarnersList({ rows }: { rows: BestEarnerRow[] }) {
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="best-earners-heading" className="rounded-xl border border-border bg-card p-4 shadow-xs">
      <h2 id="best-earners-heading" className="font-display text-lg font-semibold text-foreground">
        Best earners
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Ranked by what you kept on each, not by sales. Items without a cost are left out.
      </p>
      <ol className="mt-3 list-none space-y-3 p-0">
        {rows.map((r, i) => (
          <li key={r.key} className="flex items-baseline gap-2">
            <span className="w-6 shrink-0 text-sm tabular-nums text-muted-foreground">{i + 1}.</span>
            <span className="min-w-0 flex-1 truncate font-medium text-foreground">{r.name}</span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{r.units} sold</span>
            <span className="shrink-0 font-semibold tabular-nums text-foreground">
              {r.profitPaise < 0 ? `−${formatINR(-r.profitPaise)} loss` : formatINR(r.profitPaise)}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
