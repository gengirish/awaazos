import { TrendingDown, TrendingUp } from "lucide-react";

import { EmptyState } from "@/components/ui/empty-state";
import { BRAND_NAME } from "@/lib/brand";
import { formatINR } from "@/lib/currency";
import { costMethodSentence, expenseCategoryLabel } from "@/lib/expense";
import type { ProfitSummary } from "@/lib/profit";
import type { StoreKind } from "@/lib/store-vocabulary";

function Line({ label, value, sub, strong }: { label: string; value: string; sub?: boolean; strong?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 ${sub ? "pl-4 text-sm text-muted-foreground" : ""}`}>
      <dt className={strong ? "font-semibold text-foreground" : ""}>{label}</dt>
      <dd className={`m-0 shrink-0 tabular-nums ${strong ? "font-semibold text-foreground" : ""}`}>{value}</dd>
    </div>
  );
}

/** True when there is nothing to subtract yet: a profit figure would be a fake. */
export function summaryIsBlank(s: ProfitSummary): boolean {
  const hasCost = s.costMethod === "ITEM_COST" ? s.unitsSold - s.unitsWithoutCost > 0 : s.costOfGoodsPaise > 0;
  return !hasCost && s.runningCostsPaise === 0 && s.expenseCount === 0;
}

export function ProfitSummaryCard({
  summary: s,
  kind,
  periodLabel,
}: {
  summary: ProfitSummary;
  kind: StoreKind;
  periodLabel: string;
}) {
  if (summaryIsBlank(s)) {
    return (
      <EmptyState
        as="section"
        titleAs="h2"
        titleId="profit-summary-heading"
        aria-labelledby="profit-summary-heading"
        icon={TrendingUp}
        title="Add what you spent to see what you kept"
        description={
          s.moneyInPaise > 0
            ? `${periodLabel}: ${formatINR(s.moneyInPaise)} came in, but no costs are noted yet.`
            : "Note what you spend below, or add a cost to your items, and this fills in."
        }
      />
    );
  }

  const loss = s.keptPaise < 0;
  const unitsWithCost = s.unitsSold - s.unitsWithoutCost;
  const coverage =
    s.costMethod === "ITEM_COST"
      ? `${unitsWithCost} of ${s.unitsSold} items sold had a cost`
      : `from what you noted under ${expenseCategoryLabel("stock", kind)}`;
  const notCounted: string[] = [];
  if (s.notCounted.taxPaise > 0) notCounted.push(`${formatINR(s.notCounted.taxPaise)} tax collected (not yours)`);
  if (s.unitsWithoutCost > 0) {
    notCounted.push(`${s.unitsWithoutCost} ${s.unitsWithoutCost === 1 ? "item" : "items"} sold without a cost`);
  }
  if (s.notCounted.stockSpendPaise > 0) {
    notCounted.push(`${formatINR(s.notCounted.stockSpendPaise)} stock spend noted (cost comes from item costs)`);
  }

  return (
    <section aria-labelledby="profit-summary-heading" className="rounded-xl border border-border bg-card p-4 shadow-xs">
      <h2 id="profit-summary-heading" className="font-display text-lg font-semibold text-foreground">
        {periodLabel}
      </h2>
      <dl className="mt-3 space-y-2 text-sm">
        <Line label="Money in from orders" value={formatINR(s.goodsPaise)} strong />
        {s.deliveryFeesPaise > 0 ? (
          <Line sub label="Delivery charges collected" value={formatINR(s.deliveryFeesPaise)} />
        ) : null}
        <Line label="Cost of what you sold" value={`−${formatINR(s.costOfGoodsPaise)}`} />
        <p className="pl-4 text-xs text-muted-foreground">{coverage}</p>
        <Line label="Running costs" value={`−${formatINR(s.runningCostsPaise)}`} />
        {s.runningCosts.map((r) => (
          <div key={r.category} className="space-y-1">
            <Line sub label={expenseCategoryLabel(r.category, kind)} value={formatINR(r.amountPaise)} />
            {r.category === "fees" && s.planChargesPaise > 0 ? (
              <div className="flex items-baseline justify-between gap-3 pl-8 text-xs text-muted-foreground">
                <span>{BRAND_NAME} plan</span>
                <span className="tabular-nums">{formatINR(s.planChargesPaise)}</span>
              </div>
            ) : null}
          </div>
        ))}
      </dl>
      <div className="mt-4 border-t border-border pt-3">
        <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
          {loss ? (
            <TrendingDown className="h-4 w-4" aria-hidden="true" />
          ) : (
            <TrendingUp className="h-4 w-4" aria-hidden="true" />
          )}
          {loss ? "Loss: you spent more than came in" : "What you kept"}
        </p>
        <p className="mt-1 font-display text-3xl font-bold tabular-nums text-foreground">
          {loss ? `−${formatINR(-s.keptPaise)}` : formatINR(s.keptPaise)}
        </p>
        {s.keptPercent !== null ? <p className="text-sm text-muted-foreground">{s.keptPercent}% of money in</p> : null}
      </div>
      {notCounted.length > 0 ? (
        <p className="mt-3 text-xs text-muted-foreground">Not counted above: {notCounted.join("; ")}.</p>
      ) : null}
      <p className="mt-1 text-xs text-muted-foreground">{costMethodSentence(s.costMethod, kind)}</p>
    </section>
  );
}
