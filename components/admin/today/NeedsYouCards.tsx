import Link from "next/link";

import { Notice } from "@/components/ui/notice";
import {
  freeAccessEnding,
  namesPreview,
  newStoresWithin,
  summarizeAtRisk,
  summarizeUnpaid,
} from "@/lib/admin-today";
import { settle, surveyAnsweredIds } from "@/lib/admin-today-server";
import { ADMIN_METRICS_CONFIG } from "@/lib/admin-metrics-config";
import { formatINR } from "@/lib/currency";
import { formatIstDate } from "@/lib/datetime";
import type { LoadedOrderFunnel } from "@/lib/order-funnel-server";
import type { HeartbeatRow } from "@/lib/seller-heartbeat";
import { cn } from "@/lib/utils";

type CardProps = {
  label: string;
  labelClass: string;
  number: number;
  suffix: string;
  breakdown: string;
  action: { text: string; href: string } | null;
};

const ACTION_CLASS =
  "mt-auto inline-flex min-h-11 items-center font-extrabold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function Card({ label, labelClass, number, suffix, breakdown, action }: CardProps) {
  return (
    <article className="flex flex-col gap-2 rounded-xl border bg-card p-4">
      <h3 className={cn("text-xs font-extrabold uppercase tracking-wide", labelClass)}>{label}</h3>
      <p className="font-display text-4xl font-bold text-foreground">
        {number.toLocaleString("en-IN")}
        {suffix ? <span className="ml-2 text-base font-medium text-muted-foreground">{suffix}</span> : null}
      </p>
      <p className="text-sm text-muted-foreground">{breakdown}</p>
      {action ? (
        action.href.startsWith("#") ? (
          // A plain anchor: Next's Link moves the hash with pushState, which fires no `hashchange`,
          // and HeartbeatTabs picks its tab from that event.
          <a href={action.href} className={ACTION_CLASS}>
            {action.text}
          </a>
        ) : (
          <Link href={action.href} className={ACTION_CLASS}>
            {action.text}
          </Link>
        )
      ) : null}
    </article>
  );
}

function CardError({ label }: { label: string }) {
  return (
    <article className="flex flex-col gap-2 rounded-xl border bg-card p-4">
      <h3 className="text-xs font-extrabold uppercase tracking-wide text-muted-foreground">{label}</h3>
      <Notice tone="danger">Couldn&apos;t load this. Reload the page to try again.</Notice>
    </article>
  );
}

function joinParts(parts: (string | null)[]): string {
  return parts.filter((p): p is string => p !== null).join(" · ");
}

async function newStoresBreakdown(stores: HeartbeatRow[], canManageStores: boolean): Promise<string> {
  if (!canManageStores) return namesPreview(stores.map((s) => s.name));
  const answered = await settle("new-stores-survey", surveyAnsweredIds(stores.map((s) => s.id)));
  if (!answered.ok) return namesPreview(stores.map((s) => s.name));
  const k = answered.value.size;
  return k === 0 ? "None has answered the owner survey yet" : `${k} of ${stores.length} answered the owner survey`;
}

export async function NeedsYouCards({
  funnel,
  heartbeat,
  now,
  days,
  canManageStores,
}: {
  funnel: Promise<LoadedOrderFunnel>;
  heartbeat: Promise<HeartbeatRow[]>;
  now: Date;
  days: number;
  canManageStores: boolean;
}) {
  const [f, h] = await Promise.all([settle("needs-funnel", funnel), settle("needs-heartbeat", heartbeat)]);

  let unpaidCard: React.ReactNode;
  if (!f.ok) unpaidCard = <CardError label="Unpaid orders" />;
  else {
    const u = summarizeUnpaid(f.value.stalled);
    unpaidCard = (
      <Card
        label="Unpaid orders"
        labelClass="text-destructive"
        number={u.count}
        suffix={u.count > 0 ? `· ${formatINR(u.totalPaise)}` : ""}
        breakdown={
          u.count === 0
            ? "No unpaid orders in these days"
            : joinParts([
                u.started > 0 ? `${u.started.toLocaleString("en-IN")} started paying, not paid` : null,
                u.payOnDelivery > 0 ? `${u.payOnDelivery.toLocaleString("en-IN")} pay on delivery, not collected` : null,
                u.notStarted > 0 ? `${u.notStarted.toLocaleString("en-IN")} didn't start paying` : null,
              ])
        }
        action={
          u.count === 0
            ? null
            : canManageStores
              ? { text: "Remind sellers →", href: "/admin/metrics?leak=started#leak-heading" }
              : { text: "See unpaid orders →", href: "#unpaid-orders" }
        }
      />
    );
  }

  const cards: React.ReactNode[] = [unpaidCard];

  if (!h.ok) {
    cards.push(<CardError key="risk" label="Stores at risk" />);
    if (canManageStores) cards.push(<CardError key="free" label="Free access ending" />);
    cards.push(<CardError key="new" label="New stores" />);
  } else {
    const rows = h.value;
    const r = summarizeAtRisk(rows);
    cards.push(
      <Card
        key="risk"
        label="Stores at risk"
        labelClass="text-destructive"
        number={r.atRisk}
        suffix={`of ${r.live.toLocaleString("en-IN")} live`}
        breakdown={
          r.atRisk === 0
            ? "No store at risk"
            : joinParts([
                r.neverPaid > 0 ? `${r.neverPaid.toLocaleString("en-IN")} never paid` : null,
                r.quiet > 0
                  ? `${r.quiet.toLocaleString("en-IN")} quiet for ${r.quietMinDays ?? ADMIN_METRICS_CONFIG.heartbeat.atRiskIdleDays}+ days`
                  : null,
                r.slowing > 0 ? `${r.slowing.toLocaleString("en-IN")} slowing down` : null,
              ])
        }
        action={
          r.atRisk === 0
            ? null
            : { text: canManageStores ? "Nudge on WhatsApp →" : "See stores at risk →", href: "#heartbeat-at_risk" }
        }
      />,
    );

    if (canManageStores) {
      const ending = freeAccessEnding(rows, now);
      const shown = ending.slice(0, 3).map((e) => `${e.name} ends ${formatIstDate(e.endsAt).slice(0, 5)}`);
      const more = ending.length > 3 ? ` +${ending.length - 3} more` : "";
      cards.push(
        <Card
          key="free"
          label="Free access ending"
          labelClass="text-warning"
          number={ending.length}
          suffix="in 30 days"
          breakdown={ending.length === 0 ? "None ends in the next 30 days" : `${shown.join(" · ")}${more}`}
          action={ending.length === 0 ? null : { text: "Convert to paid →", href: "/admin/vendors" }}
        />,
      );
    }

    const fresh = newStoresWithin(rows, days);
    const breakdown = fresh.length === 0 ? "No new store" : await newStoresBreakdown(fresh, canManageStores);
    cards.push(
      <Card
        key="new"
        label="New stores"
        labelClass="text-primary"
        number={fresh.length}
        suffix={days === 7 ? "this week" : `in ${days} days`}
        breakdown={breakdown}
        action={
          fresh.length === 0
            ? null
            : { text: canManageStores ? "Ask for feedback →" : "See new stores →", href: "#heartbeat-new" }
        }
      />,
    );
  }

  return (
    <section aria-labelledby="needs-heading">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 id="needs-heading" className="font-display text-xl font-bold text-foreground">
          Needs you today
        </h2>
        <p className="text-sm text-muted-foreground">{cards.length} queues</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{cards}</div>
    </section>
  );
}
