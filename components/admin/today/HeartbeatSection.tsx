import Link from "next/link";
import { Activity } from "lucide-react";

import { HeartbeatTabs, type HeartbeatPreviewRow, type TabPreview } from "@/components/admin/today/HeartbeatTabs";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { heartbeatPreview } from "@/lib/admin-today";
import { settle } from "@/lib/admin-today-server";
import { outreachWhatsappUrl } from "@/lib/outreach-message";
import { HEARTBEAT_BADGES, type HeartbeatBadge, type HeartbeatRow, countByBadge } from "@/lib/seller-heartbeat";
import { loadNudgeTemplates, nudgeMessageFor } from "@/lib/seller-heartbeat-server";

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-extrabold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export async function HeartbeatSection({
  heartbeat,
  canNudge,
  senderName,
}: {
  heartbeat: Promise<HeartbeatRow[]>;
  canNudge: boolean;
  senderName: string | null;
}) {
  const r = await settle("heartbeat", heartbeat);
  const live = r.ok ? r.value.length : 0;

  const head = (
    <div className="flex items-center justify-between gap-3">
      <h2 id="heartbeat-section-heading" className="font-display text-xl font-bold text-foreground">
        Seller heartbeat
      </h2>
      {r.ok && live > 0 ? (
        <Link href="/admin/metrics#heartbeat-heading" className={LINK_CLASS}>
          All {live.toLocaleString("en-IN")} stores →
        </Link>
      ) : null}
    </div>
  );

  let body: React.ReactNode;
  if (!r.ok) {
    body = (
      <Notice tone="danger" className="mt-3">
        Couldn&apos;t load this. Reload the page to try again.
      </Notice>
    );
  } else if (live === 0) {
    body = <EmptyState icon={Activity} title="No live stores yet" className="mt-3" />;
  } else {
    const rows = r.value;
    // Phone numbers and message text stay on the server; the client gets only each wa.me href.
    const templates = canNudge ? await loadNudgeTemplates() : null;
    const toClient = (row: HeartbeatRow): HeartbeatPreviewRow => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      daysIdle: row.daysIdle,
      billsPrior7d: row.billsPrior7d,
      badge: row.badge,
      nudgeHref: templates ? outreachWhatsappUrl(nudgeMessageFor(row, templates, senderName), row.phone) : null,
    });
    const previews = {} as Record<HeartbeatBadge, TabPreview>;
    for (const badge of HEARTBEAT_BADGES) {
      const p = heartbeatPreview(rows, badge);
      previews[badge] = { rows: p.rows.map(toClient), neverPaid: p.neverPaid.map(toClient) };
    }
    body = <HeartbeatTabs counts={countByBadge(rows)} canNudge={canNudge} previews={previews} />;
  }

  return (
    <section id="heartbeat" aria-labelledby="heartbeat-section-heading" className="scroll-mt-4 rounded-xl border bg-card p-4">
      {head}
      {body}
    </section>
  );
}
