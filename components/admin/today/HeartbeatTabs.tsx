"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Activity } from "lucide-react";

import { NudgeAllDialog } from "@/components/admin/today/NudgeAllDialog";
import { EmptyState } from "@/components/ui/empty-state";
import { namesPreview } from "@/lib/admin-today";
import { BADGE_LABEL, type HeartbeatBadge, lastPaidLabel } from "@/lib/seller-heartbeat";
import { cn } from "@/lib/utils";

export type HeartbeatPreviewRow = {
  id: string;
  name: string;
  slug: string;
  daysIdle: number | null;
  billsPrior7d: number;
  badge: HeartbeatBadge;
  /** wa.me link, built on the server; null = no Nudge for this row. */
  nudgeHref: string | null;
};

export type TabPreview = { rows: HeartbeatPreviewRow[]; neverPaid: HeartbeatPreviewRow[] };

const TAB_ORDER: readonly HeartbeatBadge[] = ["at_risk", "new", "watch", "healthy"];
const NEVER_PAID_HREF = "/admin/metrics?badge=at_risk#heartbeat-heading";
const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function badgeFromHash(hash: string): HeartbeatBadge | null {
  const id = hash.replace(/^#/, "");
  return TAB_ORDER.find((b) => `heartbeat-${b}` === id) ?? null;
}

export function HeartbeatTabs({
  counts,
  canNudge,
  previews,
}: {
  counts: Record<HeartbeatBadge, number>;
  canNudge: boolean;
  previews: Record<HeartbeatBadge, TabPreview>;
}) {
  const [active, setActive] = useState<HeartbeatBadge>("at_risk");
  const tabRefs = useRef<Partial<Record<HeartbeatBadge, HTMLButtonElement | null>>>({});

  useEffect(() => {
    const fromHash = () => {
      const badge = badgeFromHash(window.location.hash);
      if (badge) setActive(badge);
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []);

  const select = useCallback((badge: HeartbeatBadge) => {
    setActive(badge);
    tabRefs.current[badge]?.focus();
  }, []);

  function onKeyDown(e: React.KeyboardEvent, index: number) {
    let next: number;
    if (e.key === "ArrowRight") next = (index + 1) % TAB_ORDER.length;
    else if (e.key === "ArrowLeft") next = (index - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TAB_ORDER.length - 1;
    else return;
    e.preventDefault();
    select(TAB_ORDER[next]);
  }

  const preview = previews[active];
  const hasAny = preview.rows.length > 0 || preview.neverPaid.length > 0;

  return (
    <div className="mt-3">
      <div role="tablist" aria-label="Filter stores" className="flex flex-wrap gap-2">
        {TAB_ORDER.map((badge, i) => {
          const selected = badge === active;
          return (
            <button
              key={badge}
              ref={(el) => {
                tabRefs.current[badge] = el;
              }}
              type="button"
              role="tab"
              id={`heartbeat-${badge}`}
              aria-selected={selected}
              aria-controls="heartbeat-panel"
              tabIndex={selected ? 0 : -1}
              onClick={() => setActive(badge)}
              onKeyDown={(e) => onKeyDown(e, i)}
              className={cn(
                "inline-flex h-11 items-center gap-1 rounded-full border px-4 text-sm font-semibold",
                FOCUS,
                selected
                  ? badge === "at_risk"
                    ? "border-destructive bg-destructive text-destructive-foreground"
                    : "border-foreground bg-foreground text-background"
                  : "bg-card text-foreground hover:bg-muted",
              )}
            >
              {BADGE_LABEL[badge]} <span className="tabular-nums">{counts[badge].toLocaleString("en-IN")}</span>
            </button>
          );
        })}
      </div>

      <div role="tabpanel" id="heartbeat-panel" aria-labelledby={`heartbeat-${active}`} tabIndex={0} className={cn("mt-3", FOCUS)}>
        {!hasAny ? (
          <EmptyState icon={Activity} title="No stores here" />
        ) : (
          <ul className="divide-y">
            {preview.rows.map((row) => (
              <li key={row.id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="break-words font-semibold text-foreground">
                    {canNudge ? (
                      <Link href={`/admin/vendors?q=${encodeURIComponent(row.slug)}`} className={cn("hover:underline", FOCUS)}>
                        {row.name}
                      </Link>
                    ) : (
                      row.name
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {lastPaidLabel(row.daysIdle)}
                    {row.badge === "at_risk" && row.billsPrior7d > 0
                      ? ` · was ${row.billsPrior7d} bills the week before`
                      : ""}
                  </p>
                </div>
                {row.nudgeHref ? (
                  <a
                    href={row.nudgeHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={cn(
                      "inline-flex min-h-11 shrink-0 items-center rounded-lg border border-success px-3 text-sm font-semibold text-success hover:bg-success/10",
                      FOCUS,
                    )}
                  >
                    Nudge<span className="sr-only"> {row.name} on WhatsApp, opens in a new tab</span>
                  </a>
                ) : null}
              </li>
            ))}
            {active === "at_risk" && preview.neverPaid.length > 0 ? (
              <li className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="font-semibold text-foreground">
                    {preview.neverPaid.length.toLocaleString("en-IN")}{" "}
                    {preview.neverPaid.length === 1 ? "store never paid" : "stores never paid"}
                  </p>
                  <p className="break-words text-xs text-muted-foreground">
                    {namesPreview(preview.neverPaid.map((r) => r.name))}
                  </p>
                </div>
                {canNudge ? (
                  <NudgeAllDialog
                    stores={preview.neverPaid.map((r) => ({ id: r.id, name: r.name, nudgeHref: r.nudgeHref }))}
                  />
                ) : (
                  <Link
                    href={NEVER_PAID_HREF}
                    className={cn("inline-flex min-h-11 shrink-0 items-center text-sm font-extrabold text-primary hover:underline", FOCUS)}
                  >
                    See all →
                  </Link>
                )}
              </li>
            ) : null}
          </ul>
        )}
      </div>
    </div>
  );
}
