import Link from "next/link";
import { Filter } from "lucide-react";

import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { settle } from "@/lib/admin-today-server";
import { formatINR } from "@/lib/currency";
import { formatIstDateTime } from "@/lib/datetime";
import { SOURCE_LABEL, type StalledOrder, stalledStageLabel } from "@/lib/order-funnel";
import type { LoadedOrderFunnel } from "@/lib/order-funnel-server";
import { cn } from "@/lib/utils";

const SHOWN = 3;

/** Same words as the leak map's unpaid list. */
const STATUS_LABEL: Record<StalledOrder["status"], string | null> = {
  open: null,
  cancelled: "Cancelled",
  delivered: "Handed over, not marked paid",
};

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-extrabold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

// Coloured text sits on white (a tint behind 12 px text drops it under 4.5:1); the border carries the colour.
function stagePill(o: StalledOrder): string {
  if (o.stage === "not_started") return "border border-border bg-muted text-muted-foreground";
  return o.payOnDelivery ? "border border-primary bg-card text-primary" : "border border-warning bg-card text-warning";
}

export async function UnpaidOrdersTable({ funnel }: { funnel: Promise<LoadedOrderFunnel> }) {
  const r = await settle("unpaid-orders", funnel);
  const total = r.ok ? r.value.stalled.length : 0;

  return (
    <section id="unpaid-orders" aria-labelledby="unpaid-heading" className="scroll-mt-4 rounded-xl border bg-card p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 id="unpaid-heading" className="font-display text-xl font-bold text-foreground">
          Unpaid orders
        </h2>
        {r.ok && total > SHOWN ? (
          <Link href="/admin/metrics#leak-heading" className={LINK_CLASS}>
            All {total.toLocaleString("en-IN")} →
          </Link>
        ) : null}
      </div>
      {!r.ok ? (
        <Notice tone="danger" className="mt-3">
          Couldn&apos;t load this. Reload the page to try again.
        </Notice>
      ) : total === 0 ? (
        <EmptyState icon={Filter} title="No unpaid orders in these days" className="mt-3" />
      ) : (
        // Scrolls sideways on a phone: focusable so a keyboard can scroll it (axe: scrollable-region-focusable).
        <div
          role="region"
          aria-label="Unpaid orders table"
          tabIndex={0}
          className="mt-3 overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <table className="w-full min-w-[640px] caption-bottom text-sm">
            <TableHeader>
              <TableRow>
                <TableHead scope="col" className="h-10 px-3">Store</TableHead>
                <TableHead scope="col" className="h-10 px-3">Order</TableHead>
                <TableHead scope="col" className="h-10 px-3">Placed</TableHead>
                <TableHead scope="col" className="h-10 px-3">Source</TableHead>
                <TableHead scope="col" className="h-10 px-3">Got to</TableHead>
                <TableHead scope="col" className="h-10 px-3 text-right">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.value.stalled.slice(0, SHOWN).map((o) => {
                const status = STATUS_LABEL[o.status];
                return (
                  <TableRow key={o.id}>
                    <TableCell className="px-3 py-3 font-semibold text-foreground">
                      {r.value.stores[o.vendorId]?.name ?? "Unknown store"}
                    </TableCell>
                    <TableCell className="whitespace-nowrap px-3 py-3 font-mono text-xs">{o.billNumber}</TableCell>
                    <TableCell className="whitespace-nowrap px-3 py-3 tabular-nums">{formatIstDateTime(o.createdAt)}</TableCell>
                    <TableCell className="px-3 py-3">{SOURCE_LABEL[o.source]}</TableCell>
                    <TableCell className="px-3 py-3">
                      <span className={cn("inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold", stagePill(o))}>
                        {stalledStageLabel(o)}
                      </span>
                      {status ? (
                        <span className="ml-2 rounded-full border px-2 py-0.5 text-xs text-muted-foreground">{status}</span>
                      ) : null}
                    </TableCell>
                    <TableCell className="whitespace-nowrap px-3 py-3 text-right font-semibold tabular-nums">{formatINR(o.totalPaise)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </table>
        </div>
      )}
    </section>
  );
}
