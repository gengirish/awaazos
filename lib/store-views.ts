/**
 * Store page views for the leak map (lib/order-funnel.ts), kept in Upstash, not
 * Postgres: a write per buyer view would be the wrong shape for Neon, and a KV
 * counter costs nothing while nobody is looking.
 *
 * One hash per IST day, `funnel:v1:views:<YYYYMMDD>`, field `<vendorId>|<source>`,
 * kept 60 days. `funnel:v1:since` remembers when the first view was counted, so
 * the admin page can say "counted since DD/MM/YYYY" instead of guessing.
 *
 * Fail-open both ways, like lib/drops-signal.ts: no KV → nothing is counted and
 * the read returns null, which the page shows as "not tracked". No buyer data:
 * the store id, the day and the source column, nothing else.
 */
import { waitUntil } from "@vercel/functions";

import { formatBillDateYYYYMMDD, getIstTodayStart } from "@/lib/billing-period";
import { getKv } from "@/lib/kv";
import { FUNNEL_SOURCES, type FunnelSource } from "@/lib/order-funnel";
import { SELLER_VIEWS_DAYS, type SellerStoreViews, sellerStoreViews } from "@/lib/seller-store-views";

const PREFIX = "funnel:v1";
const SINCE_KEY = `${PREFIX}:since`;
const TTL_SECONDS = 60 * 24 * 60 * 60;
const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

export function viewsKey(day: Date): string {
  return `${PREFIX}:views:${formatBillDateYYYYMMDD(day)}`;
}

/** Counts one view in the background; never throws, never delays the page. */
export function countStoreView(vendorId: string, source: FunnelSource, now: Date = new Date()): void {
  const kv = getKv();
  if (!kv) return;
  const key = viewsKey(now);
  const p = kv
    .pipeline()
    .hincrby(key, `${vendorId}|${source}`, 1)
    .expire(key, TTL_SECONDS)
    .set(SINCE_KEY, now.toISOString(), { nx: true })
    .exec()
    .catch(() => {
      // A lost view is a smaller number on an admin page, never a broken store.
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

/**
 * Views per source over the given IST days (each day's 00:00 IST instant), all
 * stores together. Null when KV is unavailable or the read fails.
 */
export async function readStoreViews(
  days: readonly Date[],
): Promise<{ since: Date | null; bySource: Record<FunnelSource, number> } | null> {
  const kv = getKv();
  if (!kv) return null;
  try {
    const p = kv.pipeline();
    p.get(SINCE_KEY);
    for (const d of days) p.hgetall(viewsKey(d));
    const [sinceRaw, ...hashes] = (await p.exec()) as [unknown, ...(Record<string, unknown> | null)[]];

    const bySource: Record<FunnelSource, number> = { instagram: 0, whatsapp: 0, direct: 0, other: 0 };
    for (const hash of hashes) {
      for (const [field, value] of Object.entries(hash ?? {})) {
        const source = field.slice(field.lastIndexOf("|") + 1);
        if ((FUNNEL_SOURCES as readonly string[]).includes(source)) bySource[source as FunnelSource] += toCount(value);
      }
    }
    const since = typeof sinceRaw === "string" ? new Date(sinceRaw) : null;
    return { since: since && !Number.isNaN(since.getTime()) ? since : null, bySource };
  } catch {
    return null;
  }
}

/** One store's views over the given IST days, oldest first; `today` is the last day's count. */
export type VendorStoreViews = {
  since: Date | null;
  bySource: Record<FunnelSource, number>;
  /** Views on the last day read (today, when the window ends today). */
  lastDay: number;
};

/**
 * One store's views for the seller's own screen: one HMGET per day for that
 * store's four fields, so no other store's counts ever leave Upstash. Null when
 * KV is unavailable or the read fails, which the screen shows as nothing at all.
 */
export async function readVendorStoreViews(vendorId: string, days: readonly Date[]): Promise<VendorStoreViews | null> {
  const kv = getKv();
  if (!kv || days.length === 0) return null;
  const fields = FUNNEL_SOURCES.map((source) => `${vendorId}|${source}`);
  try {
    const p = kv.pipeline();
    p.get(SINCE_KEY);
    for (const d of days) p.hmget(viewsKey(d), ...fields);
    const [sinceRaw, ...hashes] = (await p.exec()) as [unknown, ...(Record<string, unknown> | null)[]];

    const bySource: Record<FunnelSource, number> = { instagram: 0, whatsapp: 0, direct: 0, other: 0 };
    let lastDay = 0;
    hashes.forEach((hash, i) => {
      for (const source of FUNNEL_SOURCES) {
        const n = toCount(hash?.[`${vendorId}|${source}`]);
        bySource[source] += n;
        if (i === hashes.length - 1) lastDay += n;
      }
    });
    const since = typeof sinceRaw === "string" ? new Date(sinceRaw) : null;
    return { since: since && !Number.isNaN(since.getTime()) ? since : null, bySource, lastDay };
  } catch {
    return null;
  }
}

/**
 * The seller's card on /orders: the last SELLER_VIEWS_DAYS IST days, today
 * included. Null when KV is unavailable, so the card simply isn't shown.
 */
export async function loadSellerStoreViews(vendorId: string, now: Date = new Date()): Promise<SellerStoreViews | null> {
  // 00:00 IST today. getIstTodayStart is UTC midnight of the IST date; IST is +5:30 with no daylight saving.
  const today = getIstTodayStart(now).getTime() - IST_OFFSET_MS;
  const days = Array.from({ length: SELLER_VIEWS_DAYS }, (_, i) => new Date(today - (SELLER_VIEWS_DAYS - 1 - i) * DAY_MS));
  const read = await readVendorStoreViews(vendorId, days);
  if (!read) return null;
  return sellerStoreViews({ ...read, windowStart: days[0]! });
}
