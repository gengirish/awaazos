import Link from "next/link";

import { formatINR } from "@/lib/currency";
import type { DropProfitRow } from "@/lib/profit";

function formatDay(key: string): string {
  const [y, m, d] = key.split("-");
  return `${d}/${m}/${y}`;
}

/** One row per pre-order: money in, spent, kept. Server-rendered; the link opens its Money page. */
export function DropProfitList({ rows }: { rows: DropProfitRow[] }) {
  if (rows.length === 0) return null;
  return (
    <ul className="divide-y rounded-xl border bg-card">
      {rows.map((r) => (
        <li key={r.dropId} className="space-y-1 px-3 py-2.5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <Link
                href={`/drops/${r.dropId}/money`}
                className="-my-2 flex min-h-11 items-center rounded-md text-sm font-semibold [overflow-wrap:anywhere] hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              >
                {r.title}
              </Link>
              <p className="text-xs text-muted-foreground">{formatDay(r.dateKey)}</p>
            </div>
            <div className="shrink-0 text-right">
              <p className="text-xs text-muted-foreground">Kept</p>
              <p className="text-sm font-semibold tabular-nums">
                {formatINR(r.keptPaise)}
                {r.keptPercent !== null ? ` (${r.keptPercent}%)` : ""}
              </p>
            </div>
          </div>
          <p className="text-xs text-muted-foreground tabular-nums">
            Money in {formatINR(r.moneyInPaise)} · Spent {formatINR(r.spentPaise)}
          </p>
          {r.unitsWithoutCost > 0 ? (
            <p className="text-xs text-muted-foreground">
              {r.unitsWithoutCost} {r.unitsWithoutCost === 1 ? "item was" : "items were"} sold without a cost, so
              the cost above may be too low.
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
