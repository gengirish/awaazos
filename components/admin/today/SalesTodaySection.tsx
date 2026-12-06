import Link from "next/link";
import { Store } from "lucide-react";

import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { settle, loadSalesToday } from "@/lib/admin-today-server";
import { formatINR } from "@/lib/currency";
import { PIPELINE_TILE_LABEL, PIPELINE_TILE_ORDER, queueReason } from "@/lib/demo-pipeline";

const SECTION = "rounded-xl border border-border bg-card p-4";
const HEADING = "font-display text-xl font-bold";
const LINK = "inline-flex min-h-11 items-center text-sm font-extrabold text-primary hover:underline";
const QUEUE_SHOWN = 3;

const count = (n: number) => n.toLocaleString("en-IN");

/** A sales intern's Today: their demo-store pipeline and their own revenue share. */
export async function SalesTodaySection({ userId, now }: { userId: string; now: Date }) {
  const r = await settle("sales-today", loadSalesToday(userId, now));
  if (!r.ok) {
    return (
      <section aria-labelledby="sales-today-error" className={SECTION}>
        <h2 id="sales-today-error" className={HEADING}>
          Your demo stores
        </h2>
        <Notice tone="danger" className="mt-3">
          Couldn&apos;t load this. Reload the page to try again.
        </Notice>
      </section>
    );
  }
  const { queue, tiles, storesBuilt, earnings } = r.value;
  const latestMonth = earnings?.months[0] ?? null;

  return (
    <>
      <section aria-labelledby="sales-pipeline-heading" className={SECTION}>
        <div className="flex flex-wrap items-center justify-between gap-x-4">
          <h2 id="sales-pipeline-heading" className={HEADING}>
            Your demo stores
          </h2>
          <Link href="/admin/demo-stores" className={LINK}>
            Open pipeline →
          </Link>
        </div>
        {storesBuilt === 0 ? (
          <EmptyState
            className="mt-3"
            icon={Store}
            title="You haven't built a demo store yet"
            description="Stores you build show up here with their invite status."
            action={
              <Link href="/admin/demo-stores/new" className={LINK}>
                Build a demo store
              </Link>
            }
          />
        ) : (
          <>
            <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {PIPELINE_TILE_ORDER.map((tile) => (
                <div key={tile} className="rounded-lg border border-border p-3">
                  <dt className="text-sm text-muted-foreground">{PIPELINE_TILE_LABEL[tile]}</dt>
                  <dd className="font-display text-3xl font-bold">{count(tiles[tile])}</dd>
                </div>
              ))}
            </dl>
            <h3 className="mt-4 text-sm font-extrabold">
              Today&apos;s queue: {count(queue.length)} to do
            </h3>
            {queue.length === 0 ? (
              <p className="mt-1 text-sm text-muted-foreground">Nothing due today</p>
            ) : (
              <ul className="mt-1 divide-y divide-border">
                {queue.slice(0, QUEUE_SHOWN).map((item) => (
                  <li key={item.id} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
                    <span className="font-semibold">{item.name}</span>
                    <span className="text-sm text-muted-foreground">{queueReason(item.facts, now)}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>

      <section aria-labelledby="sales-earnings-heading" className={SECTION}>
        <div className="flex flex-wrap items-center justify-between gap-x-4">
          <h2 id="sales-earnings-heading" className={HEADING}>
            Your earnings
          </h2>
          <Link href="/admin/earnings" className={LINK}>
            See earnings →
          </Link>
        </div>
        {earnings === null ? (
          <p className="mt-2 text-sm text-muted-foreground">
            Nothing earned yet: you earn once a store you built pays.
          </p>
        ) : (
          <div className="mt-2">
            <p className="font-display text-3xl font-bold">{formatINR(earnings.totalSharePaise)}</p>
            <p className="text-sm text-muted-foreground">
              {count(earnings.stores.length)} paying stores of {count(storesBuilt)} built
            </p>
            {latestMonth ? (
              <p className="mt-1 text-sm">
                {latestMonth.label}: {formatINR(latestMonth.sharePaise)}
              </p>
            ) : null}
          </div>
        )}
      </section>
    </>
  );
}
