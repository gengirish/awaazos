/**
 * Database side of /admin Today. It only calls the loaders /admin/metrics, /admin/demo-stores and
 * /admin/earnings already use, so a number here is the number there for the same window. Read on
 * page render only, never on a timer (Neon can sleep).
 */
import { type AdminMetrics, getAdminMetrics } from "@/lib/admin-metrics";
import { type TodayPeriod, TODAY_PERIOD_DAYS } from "@/lib/admin-today";
import { type PipelineTile, pipelineState, pipelineTile, sortQueue } from "@/lib/demo-pipeline";
import { type PipelineItem, loadPipelineItems } from "@/lib/demo-pipeline-server";
import { logger } from "@/lib/logger";
import { type LoadedOrderFunnel, loadOrderFunnel } from "@/lib/order-funnel-server";
import { loadSurveyAnswersFor } from "@/lib/owner-survey-server";
import { type RepEarnings, loadSalesEarnings } from "@/lib/sales-earnings-server";
import { demoVendorIdsBuiltBy } from "@/lib/sales-scope";
import type { HeartbeatRow } from "@/lib/seller-heartbeat";
import { loadSellerHeartbeat } from "@/lib/seller-heartbeat-server";

export type TodayLoads = {
  metrics: Promise<AdminMetrics>;
  funnel: Promise<LoadedOrderFunnel>;
  heartbeat: Promise<HeartbeatRow[]>;
};

/**
 * Starts the three reads at once and hands back the promises, not the results, so each section of the
 * page awaits only what it shows inside its own <Suspense>. Every promise must be awaited by some
 * section (an unawaited rejection would be unhandled). Contacts only when `withContacts` (SUPER_ADMIN).
 */
export function startTodayLoads(now: Date, { period, withContacts }: { period: TodayPeriod; withContacts: boolean }): TodayLoads {
  const days = TODAY_PERIOD_DAYS[period];
  const loads: TodayLoads = {
    metrics: getAdminMetrics(now, { days }),
    funnel: loadOrderFunnel(now, { withContacts, days }),
    heartbeat: loadSellerHeartbeat(now, { withContacts }),
  };
  // A rejection is reported by the sections that await it (`settle`); this only stops Node calling
  // it unhandled if it lands before the first section attaches.
  for (const p of Object.values(loads)) p.catch(() => undefined);
  return loads;
}

export type Settled<T> = { ok: true; value: T } | { ok: false };

/** Awaits one section's data; a failure is logged (no detail beyond the section) and shown in place. */
export async function settle<T>(section: string, p: Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await p };
  } catch (err) {
    logger.error({ section, err: err instanceof Error ? err.message : "unknown" }, "admin today section failed");
    return { ok: false };
  }
}

/** Of `vendorIds`, the stores whose owner has answered the survey (SUPER_ADMIN data, as on /admin/survey). */
export async function surveyAnsweredIds(vendorIds: string[]): Promise<Set<string>> {
  return new Set((await loadSurveyAnswersFor(vendorIds)).keys());
}

export type SalesToday = {
  /** Today queue, in the pipeline page's order (`sortQueue`). */
  queue: PipelineItem[];
  /** Counts per pipeline tile, as the pipeline page's tiles show them. */
  tiles: Record<PipelineTile, number>;
  storesBuilt: number;
  /** This rep's share across every month; null before any store they built has paid. */
  earnings: RepEarnings | null;
};

/** A sales intern's Today: only the demo stores they built (`demoVendorIdsBuiltBy`) and their own share. */
export async function loadSalesToday(userId: string, now: Date): Promise<SalesToday> {
  const ids = await demoVendorIdsBuiltBy(`admin:${userId}`);
  const [items, earnings] = await Promise.all([loadPipelineItems(ids, now), loadSalesEarnings(userId)]);
  const tiles: Record<PipelineTile, number> = { built: 0, sent: 0, expired: 0, claimed: 0 };
  for (const item of items) {
    const tile = pipelineTile(pipelineState(item.facts, now).status);
    if (tile) tiles[tile] += 1;
  }
  return { queue: sortQueue(items, now), tiles, storesBuilt: ids.length, earnings: earnings[0] ?? null };
}
