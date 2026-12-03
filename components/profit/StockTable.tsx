import { formatINR } from "@/lib/currency";
import type { StockTableRow } from "@/lib/profit-server";

const NONE = "-";

export function StockTable({ rows }: { rows: StockTableRow[] }) {
  return (
    <section aria-labelledby="stock-table-heading" className="min-w-0 rounded-xl border border-border bg-card p-4 shadow-xs">
      <h2 id="stock-table-heading" className="font-display text-lg font-semibold text-foreground">
        Stock and profit by item
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Bought and sold in this period. Left and its value are as of now, at the current cost.
      </p>
      <div className="mt-3 overflow-x-auto" tabIndex={0} role="region" aria-labelledby="stock-table-heading">
        <table className="w-full min-w-[40rem] border-collapse text-sm">
          <thead>
            <tr className="border-b border-border text-left text-muted-foreground">
              <th scope="col" className="py-2 pr-3 font-medium">
                Item
              </th>
              <th scope="col" className="px-2 py-2 text-right font-medium">
                Bought
              </th>
              <th scope="col" className="px-2 py-2 text-right font-medium">
                Sold
              </th>
              <th scope="col" className="px-2 py-2 text-right font-medium">
                Profit
              </th>
              <th scope="col" className="px-2 py-2 text-right font-medium">
                Left
              </th>
              <th scope="col" className="py-2 pl-2 text-right font-medium">
                Value left
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="border-b border-border/60 align-top">
                <th scope="row" className="py-2 pr-3 text-left font-medium text-foreground">
                  {r.name}
                  {r.variantLabel ? <span className="font-normal text-muted-foreground"> · {r.variantLabel}</span> : null}
                </th>
                <td className="px-2 py-2 text-right tabular-nums">
                  {r.boughtQty}
                  {r.boughtQty > 0 && r.boughtPaise > 0 ? (
                    <span className="block text-xs text-muted-foreground">{formatINR(r.boughtPaise)}</span>
                  ) : null}
                </td>
                <td className="px-2 py-2 text-right tabular-nums">
                  {r.soldQty}
                  {r.soldQty > 0 ? <span className="block text-xs text-muted-foreground">{formatINR(r.soldPaise)}</span> : null}
                </td>
                <td className="px-2 py-2 text-right tabular-nums">
                  {r.profitPaise === null ? NONE : r.profitPaise < 0 ? `−${formatINR(-r.profitPaise)}` : formatINR(r.profitPaise)}
                </td>
                <td className="px-2 py-2 text-right tabular-nums">{r.left === null ? NONE : r.left}</td>
                <td className="py-2 pl-2 text-right tabular-nums">{r.valuePaise === null ? NONE : formatINR(r.valuePaise)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
