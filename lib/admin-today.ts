/**
 * /admin "Today": what needs an admin right now. Pure and client-safe.
 *
 * Every number here is derived from what the existing /admin/metrics loaders already return
 * (`getAdminMetrics`, `loadOrderFunnel`, `loadSellerHeartbeat`); nothing is counted a second way, so
 * Today and /admin/metrics agree for the same window. Windows are complete IST days with today left
 * out, like /admin/metrics; "today so far" is its own figure. Money stays integer paise.
 */
import { z } from "zod";

import { ADMIN_METRICS_CONFIG } from "@/lib/admin-metrics-config";
import type { TripwireResult } from "@/lib/admin-tripwires";
import { sumPaise } from "@/lib/currency";
import { formatIstDate } from "@/lib/datetime";
import { utcToIstParts } from "@/lib/drops-time";
import { FUNNEL_SOURCES, type FunnelSource, type OrderFunnel, SOURCE_LABEL, type StalledOrder, stepRate } from "@/lib/order-funnel";
import type { HeartbeatBadge, HeartbeatRow } from "@/lib/seller-heartbeat";

const MS_PER_DAY = 86_400_000;

// ---------------------------------------------------------------------------
// Period (?period=7d|30d)

export const TODAY_PERIODS = ["7d", "30d"] as const;
export type TodayPeriod = (typeof TODAY_PERIODS)[number];

export const TODAY_PERIOD_DAYS: Record<TodayPeriod, number> = { "7d": ADMIN_METRICS_CONFIG.windowDays, "30d": 30 };

/** Anything else (missing, repeated, unknown) is the default 7 days. */
export const todayPeriodSchema = z.enum(TODAY_PERIODS).catch("7d");

export function parseTodayPeriod(raw: string | string[] | undefined): TodayPeriod {
  return todayPeriodSchema.parse(Array.isArray(raw) ? raw[0] : raw);
}

// ---------------------------------------------------------------------------
// Header

const IST_WEEKDAY = new Intl.DateTimeFormat("en-IN", { weekday: "long", timeZone: "Asia/Kolkata" });

/** "Saturday, 05/12/2026 · 13:38 IST" (24 h). */
export function todayStamp(now: Date): string {
  return `${IST_WEEKDAY.format(now)}, ${formatIstDate(now)} · ${utcToIstParts(now).hm} IST`;
}

/** By the IST hour: before 12 morning, before 17 afternoon, then evening. */
export function istGreeting(now: Date): "Good morning" | "Good afternoon" | "Good evening" {
  const hour = Number(utcToIstParts(now).hm.slice(0, 2));
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

/** "28/11–04/12" for [start, endExclusive): the last day shown is the one before `endExclusive`. */
export function periodRange(start: Date, endExclusive: Date): string {
  const last = new Date(endExclusive.getTime() - 1);
  return `${formatIstDate(start).slice(0, 5)}–${formatIstDate(last).slice(0, 5)}`;
}

// ---------------------------------------------------------------------------
// Needs you today

export type UnpaidSummary = {
  count: number;
  totalPaise: number;
  /** Placed, payment never started. */
  notStarted: number;
  /** Started paying online or claimed, not paid. */
  started: number;
  /** Pay on delivery, not collected. */
  payOnDelivery: number;
};

/** The same orders, in the same three groups, as the leak map's "Unpaid orders" (`stalledStageLabel`). */
export function summarizeUnpaid(stalled: readonly StalledOrder[]): UnpaidSummary {
  let notStarted = 0;
  let started = 0;
  let payOnDelivery = 0;
  for (const o of stalled) {
    if (o.stage === "not_started") notStarted += 1;
    else if (o.payOnDelivery) payOnDelivery += 1;
    else started += 1;
  }
  return { count: stalled.length, totalPaise: sumPaise(stalled.map((o) => o.totalPaise)), notStarted, started, payOnDelivery };
}

export type AtRiskSummary = {
  atRisk: number;
  /** Real, active stores: every heartbeat row. */
  live: number;
  /** At risk and never paid. */
  neverPaid: number;
  /** At risk with no paid bill for `atRiskIdleDays` (7) or more IST days. */
  quiet: number;
  /** The fewest idle days among `quiet` ("quiet for 13+ days"); null with none quiet. */
  quietMinDays: number | null;
  /** At risk because paid bills fell by half or more (paid recently, so not quiet). */
  slowing: number;
};

export function summarizeAtRisk(rows: readonly HeartbeatRow[]): AtRiskSummary {
  const idleDays = ADMIN_METRICS_CONFIG.heartbeat.atRiskIdleDays;
  let atRisk = 0;
  let neverPaid = 0;
  let quiet = 0;
  let slowing = 0;
  let quietMinDays: number | null = null;
  for (const r of rows) {
    if (r.badge !== "at_risk") continue;
    atRisk += 1;
    if (r.daysIdle === null) neverPaid += 1;
    else if (r.daysIdle >= idleDays) {
      quiet += 1;
      quietMinDays = quietMinDays === null ? r.daysIdle : Math.min(quietMinDays, r.daysIdle);
    } else slowing += 1;
  }
  return { atRisk, live: rows.length, neverPaid, quiet, quietMinDays, slowing };
}

export const FREE_ACCESS_SOON_DAYS = 30;

export type EndingAccess = { id: string; name: string; slug: string; endsAt: Date };

/**
 * Stores on the trial or on free access (both are `trialEndsAt`, see `billingAccess`) whose end falls
 * within `withinDays` of `now`, soonest first. Paying stores never appear: their row carries null.
 */
export function freeAccessEnding(rows: readonly HeartbeatRow[], now: Date, withinDays = FREE_ACCESS_SOON_DAYS): EndingAccess[] {
  const until = now.getTime() + withinDays * MS_PER_DAY;
  return rows
    .flatMap((r) => {
      const t = r.trialEndsAt?.getTime();
      return t !== undefined && t > now.getTime() && t <= until ? [{ id: r.id, name: r.name, slug: r.slug, endsAt: r.trialEndsAt! }] : [];
    })
    .sort((a, b) => a.endsAt.getTime() - b.endsAt.getTime() || a.name.localeCompare(b.name));
}

/** Stores that signed up within the last `days` IST days (today counts as day 0), newest first. */
export function newStoresWithin(rows: readonly HeartbeatRow[], days: number): HeartbeatRow[] {
  return rows.filter((r) => r.ageDays < days).sort((a, b) => a.ageDays - b.ageDays || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// Funnel

export type FunnelStageKey = "views" | "placed" | "started" | "paid";

export type FunnelStageRow = {
  key: FunnelStageKey;
  label: string;
  /** null: store views not counted for the whole window (the leak map then leaves them out too). */
  count: number | null;
};

export function funnelStages(funnel: Pick<OrderFunnel, "views" | "placed" | "started" | "paid">): FunnelStageRow[] {
  return [
    { key: "views", label: "Store views", count: funnel.views.status === "full" ? funnel.views.counts.total : null },
    { key: "placed", label: "Order placed", count: funnel.placed.total },
    { key: "started", label: "Payment started", count: funnel.started.total },
    { key: "paid", label: "Paid", count: funnel.paid.total },
  ];
}

export type SourceConversion = {
  source: FunnelSource;
  label: string;
  /** null when views weren't counted for the whole window. */
  views: number | null;
  orders: number;
  /** Orders ÷ views as "26%" (`stepRate`); null without views. */
  rate: string | null;
  /** Instagram while its tracking check has fired: its numbers can't be trusted. */
  suspect: boolean;
};

/**
 * Store views → orders per source, the leak map's first step. "Other" (Facebook, Messenger) is left
 * out while it has neither views nor orders.
 */
export function sourceConversions(
  funnel: Pick<OrderFunnel, "views" | "placed">,
  tripwires: readonly TripwireResult[],
): SourceConversion[] {
  const instagramFired = tripwires.some((t) => t.id === "instagram" && t.status === "fired");
  return FUNNEL_SOURCES.flatMap((source) => {
    const views = funnel.views.status === "full" ? funnel.views.counts.bySource[source] : null;
    const orders = funnel.placed.bySource[source];
    if (source === "other" && !views && orders === 0) return [];
    return [
      {
        source,
        label: SOURCE_LABEL[source],
        views,
        orders,
        rate: views === null ? null : stepRate(orders, views),
        suspect: source === "instagram" && instagramFired,
      },
    ];
  });
}

// ---------------------------------------------------------------------------
// Seller heartbeat preview

export const HEARTBEAT_PREVIEW_LIMIT = 5;

export type HeartbeatPreview = {
  /** Up to `limit` rows of the badge, riskiest first (`buildHeartbeat` order). */
  rows: HeartbeatRow[];
  /** At risk only: never-paid stores, grouped into one "N stores never paid" row instead. */
  neverPaid: HeartbeatRow[];
};

export function heartbeatPreview(rows: readonly HeartbeatRow[], badge: HeartbeatBadge, limit = HEARTBEAT_PREVIEW_LIMIT): HeartbeatPreview {
  const ofBadge = rows.filter((r) => r.badge === badge);
  if (badge !== "at_risk") return { rows: ofBadge.slice(0, limit), neverPaid: [] };
  return {
    rows: ofBadge.filter((r) => r.daysIdle !== null).slice(0, limit),
    neverPaid: ofBadge.filter((r) => r.daysIdle === null),
  };
}

/** "Prankie's, Silvi's, Batternest +4": the first `shown` names, then how many more. */
export function namesPreview(names: readonly string[], shown = 3): string {
  const head = names.slice(0, shown).join(", ");
  return names.length > shown ? `${head} +${names.length - shown}` : head;
}
