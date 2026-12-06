import { Minus, TrendingDown, TrendingUp } from "lucide-react";

import { Notice } from "@/components/ui/notice";
import { ONE_DECIMAL, changeToneClass, formatVoiceShare } from "@/lib/admin-format";
import { type MetricChange, describeChange } from "@/lib/admin-metric-change";
import type { AdminMetrics } from "@/lib/admin-metrics";
import { ADMIN_METRICS_CONFIG } from "@/lib/admin-metrics-config";
import { settle } from "@/lib/admin-today-server";
import { formatINR } from "@/lib/currency";
import { cn } from "@/lib/utils";

function Change({ change, days }: { change: MetricChange; days: number }) {
  const Icon = change.tone === "up" ? TrendingUp : change.tone === "down" ? TrendingDown : Minus;
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <span className={cn("inline-flex items-center gap-1 font-semibold tabular-nums", changeToneClass(change))}>
        <Icon className="size-4" aria-hidden="true" />
        {change.label}
      </span>
      <span className="text-muted-foreground">vs previous {days} days</span>
      {change.smallBase ? (
        <span className="rounded-full border px-2 py-0.5 text-xs text-muted-foreground">small base</span>
      ) : null}
    </p>
  );
}

function Cell({ label, value, className, children }: { label: string; value: string; className?: string; children: React.ReactNode }) {
  return (
    <div className="bg-card">
      <div className={cn("flex h-full flex-col gap-1 p-4", className)}>
        <p className="text-sm font-medium text-muted-foreground">{label}</p>
        <p className="font-display text-3xl font-bold tabular-nums text-foreground">{value}</p>
        {children}
      </div>
    </div>
  );
}

export async function KpiStrip({ metrics, days }: { metrics: Promise<AdminMetrics>; days: number }) {
  const r = await settle("kpi-strip", metrics);
  if (!r.ok) {
    return (
      <section aria-labelledby="kpi-heading">
        <h2 id="kpi-heading" className="sr-only">
          Key numbers
        </h2>
        <Notice tone="danger">Couldn&apos;t load this. Reload the page to try again.</Notice>
      </section>
    );
  }
  const m = r.value;
  const { smallBase } = ADMIN_METRICS_CONFIG;
  const gmvChange = describeChange(m.gmvPaise.current, m.gmvPaise.prior, smallBase.gmvPaise, { kind: "paise" });
  const sellersChange = describeChange(m.activeSellers.current, m.activeSellers.prior, smallBase.activeSellers, {
    kind: "count",
    singular: "seller",
    plural: "sellers",
  });
  const bills = m.today.paidBills;

  return (
    <section aria-labelledby="kpi-heading">
      <h2 id="kpi-heading" className="sr-only">
        Key numbers
      </h2>
      <div className="grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-2 lg:grid-cols-5">
        <Cell label="Sales (GMV)" value={formatINR(m.gmvPaise.current)}>
          <Change change={gmvChange} days={days} />
        </Cell>
        <Cell label="Active sellers" value={m.activeSellers.current.toLocaleString("en-IN")}>
          <Change change={sellersChange} days={days} />
        </Cell>
        <Cell label="Bills / seller / day" value={ONE_DECIMAL.format(m.billsPerSellerPerDayMedian)}>
          <p className="text-sm text-muted-foreground">Median of active sellers</p>
        </Cell>
        <Cell label="Voice share" value={formatVoiceShare(m.voiceShare.share)}>
          <p className="text-sm text-muted-foreground">
            {m.voiceShare.voiceBills.toLocaleString("en-IN")} of {m.voiceShare.paidBills.toLocaleString("en-IN")} paid
            bills by voice
          </p>
        </Cell>
        <Cell label="Today so far" value={formatINR(m.today.gmvPaise)} className="bg-primary/10">
          <p className="text-sm text-muted-foreground">
            {bills.toLocaleString("en-IN")} paid {bills === 1 ? "bill" : "bills"} since midnight IST
          </p>
        </Cell>
      </div>
    </section>
  );
}
