import Link from "next/link";
import { Filter, TriangleAlert } from "lucide-react";

import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import type { AdminMetrics } from "@/lib/admin-metrics";
import { funnelStages, sourceConversions } from "@/lib/admin-today";
import { settle } from "@/lib/admin-today-server";
import type { LoadedOrderFunnel } from "@/lib/order-funnel-server";
import { stepRate } from "@/lib/order-funnel";
import { cn } from "@/lib/utils";

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-extrabold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function Heading() {
  return (
    <div className="flex items-center justify-between gap-3">
      <h2 id="funnel-heading" className="font-display text-xl font-bold text-foreground">
        Where buyers drop off
      </h2>
      <Link href="/admin/metrics#leak-heading" className={LINK_CLASS}>
        Full leak map →
      </Link>
    </div>
  );
}

function Bar({ percent, tone }: { percent: number; tone: "primary" | "success" }) {
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 100 12" preserveAspectRatio="none" className="h-3 w-full">
      <rect x="0" y="0" width="100" height="12" rx="2" className="fill-muted" />
      <rect x="0" y="0" width={percent} height="12" rx="2" className={tone === "success" ? "fill-success" : "fill-primary"} />
    </svg>
  );
}

/** Store views → placed → payment started → paid, then views → orders per source (lib/admin-today.ts). */
export async function FunnelSummary({
  funnel,
  metrics,
}: {
  funnel: Promise<LoadedOrderFunnel>;
  metrics: Promise<AdminMetrics>;
}) {
  const [f, m] = await Promise.all([settle("funnel", funnel), settle("funnel-metrics", metrics)]);
  if (!f.ok || !m.ok) {
    return (
      <section id="funnel" aria-labelledby="funnel-heading" className="scroll-mt-4 rounded-xl border bg-card p-4">
        <Heading />
        <Notice tone="danger" className="mt-3">
          Couldn&apos;t load this. Reload the page to try again.
        </Notice>
      </section>
    );
  }

  const data = f.value;
  const stages = funnelStages(data);
  const max = Math.max(0, ...stages.flatMap((s) => (s.count === null ? [] : [s.count])));
  const empty = data.placed.total === 0 && stages[0].count === null;
  const conversions = sourceConversions(data, m.value.tripwires);
  const overallRate = data.views.status === "full" ? stepRate(data.placed.total, data.views.counts.total) : null;
  const overallPct = overallRate === null ? null : parseInt(overallRate, 10);

  return (
    <section id="funnel" aria-labelledby="funnel-heading" className="scroll-mt-4 rounded-xl border bg-card p-4">
      <Heading />
      {empty ? (
        <EmptyState icon={Filter} title="No storefront orders in these days" className="mt-3" />
      ) : (
        <>
          <ul className="mt-3 space-y-3">
            {stages.map((s) => (
              <li key={s.key} className="grid grid-cols-[7.5rem_1fr_auto] items-center gap-3 text-sm">
                <span className="font-semibold text-foreground">{s.label}</span>
                {s.count === null ? (
                  <span className="col-span-2 text-muted-foreground">Not counted for all these days</span>
                ) : (
                  <>
                    <Bar percent={max > 0 ? Math.round((s.count / max) * 100) : 0} tone={s.key === "paid" ? "success" : "primary"} />
                    <span className="min-w-10 text-right font-semibold tabular-nums text-foreground">
                      {s.count.toLocaleString("en-IN")}
                    </span>
                  </>
                )}
              </li>
            ))}
          </ul>

          {data.biggestLeak ? (
            <p className="mt-4 rounded-lg bg-destructive/10 px-3 py-2 text-sm font-semibold text-destructive">
              Biggest leak: {data.biggestLeak.from} → {data.biggestLeak.to}, {data.biggestLeak.lost.toLocaleString("en-IN")} of{" "}
              {data.biggestLeak.of.toLocaleString("en-IN")} ({stepRate(data.biggestLeak.lost, data.biggestLeak.of)}) lost
            </p>
          ) : null}

          <ul className="mt-4 divide-y border-t">
            {conversions.map((c) => {
              const pct = c.rate === null ? null : parseInt(c.rate, 10);
              const good = pct !== null && overallPct !== null && pct >= overallPct;
              return (
                <li key={c.source} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-sm">
                  <span className="font-semibold text-foreground">{c.label}</span>
                  <span className="text-muted-foreground">
                    {c.views === null
                      ? `${c.orders.toLocaleString("en-IN")} orders · views not counted`
                      : `${c.views.toLocaleString("en-IN")} views → ${c.orders.toLocaleString("en-IN")} orders`}
                  </span>
                  <span className="flex items-center gap-3">
                    {c.rate !== null ? (
                      <span className={cn("font-semibold tabular-nums", good ? "text-success" : "text-muted-foreground")}>
                        {c.rate} convert
                      </span>
                    ) : null}
                    {c.suspect ? (
                      <span className="inline-flex items-center gap-1 font-semibold text-warning">
                        <TriangleAlert className="size-4" aria-hidden="true" />
                        Tracking suspect
                      </span>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
