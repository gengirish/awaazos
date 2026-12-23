/**
 * Instant demo store funnel counts (docs/TRY_STORE.md, PRD R10), kept in Upstash like
 * store views (lib/store-views.ts): a counter per event per IST day, nothing in Postgres.
 *
 * One hash per IST day, `try:funnel:v1:<YYYYMMDD>`, field = the event name, kept 60 days.
 * Stores made and kept are not counted here: they are DemoAuditLog rows with actor `try`.
 *
 * No visitor data at all: no IP, no store, no prompt, only the event and the day.
 * Fail-open both ways: no KV → nothing is counted and the read returns null.
 */
import { waitUntil } from "@vercel/functions";

import { formatBillDateYYYYMMDD } from "@/lib/billing-period";
import { getKv } from "@/lib/kv";

export const TRY_FUNNEL_EVENTS = ["try_page_view", "offer_page_view", "generate_started", "edit_saved", "share_tapped", "claim_started"] as const;
export type TryFunnelEvent = (typeof TRY_FUNNEL_EVENTS)[number];

const TTL_SECONDS = 60 * 24 * 60 * 60;

export function tryFunnelKey(day: Date): string {
  return `try:funnel:v1:${formatBillDateYYYYMMDD(day)}`;
}

/** Counts one event in the background; never throws, never delays the response. */
export function countTryEvent(event: TryFunnelEvent, now: Date = new Date()): void {
  const kv = getKv();
  if (!kv) return;
  const key = tryFunnelKey(now);
  const p = kv
    .pipeline()
    .hincrby(key, event, 1)
    .expire(key, TTL_SECONDS)
    .exec()
    .catch(() => {
      // A lost count is a smaller number on an admin page, never a broken page.
    });
  try {
    waitUntil(p);
  } catch {
    // Outside Vercel the promise simply runs on.
  }
}

function toCount(v: unknown): number {
  const n = typeof v === "number" ? v : Number.parseInt(String(v), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Each event's total over the given IST days (each day's 00:00 IST instant). Null when KV is unavailable. */
export async function readTryFunnel(days: readonly Date[]): Promise<Record<TryFunnelEvent, number> | null> {
  const kv = getKv();
  if (!kv) return null;
  try {
    const p = kv.pipeline();
    for (const d of days) p.hgetall(tryFunnelKey(d));
    const hashes = (await p.exec()) as (Record<string, unknown> | null)[];
    const totals = Object.fromEntries(TRY_FUNNEL_EVENTS.map((e) => [e, 0])) as Record<TryFunnelEvent, number>;
    for (const hash of hashes) {
      for (const [field, value] of Object.entries(hash ?? {})) {
        if ((TRY_FUNNEL_EVENTS as readonly string[]).includes(field)) totals[field as TryFunnelEvent] += toCount(value);
      }
    }
    return totals;
  } catch {
    return null;
  }
}
