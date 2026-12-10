import { describe, expect, it } from "vitest";

import { ADMIN_METRICS_CONFIG } from "@/lib/admin-metrics-config";
import type { TripwireResult } from "@/lib/admin-tripwires";
import {
  FREE_ACCESS_SOON_DAYS,
  HEARTBEAT_PREVIEW_LIMIT,
  TODAY_PERIOD_DAYS,
  funnelStages,
  freeAccessEnding,
  heartbeatPreview,
  istGreeting,
  namesPreview,
  newStoresWithin,
  parseTodayPeriod,
  periodRange,
  sourceConversions,
  summarizeAtRisk,
  summarizeUnpaid,
  todayPeriodSchema,
  todayStamp,
} from "@/lib/admin-today";
import { type OrderFunnel, type StageCounts, type StalledOrder, stalledStageLabel } from "@/lib/order-funnel";
import type { HeartbeatBadge, HeartbeatRow } from "@/lib/seller-heartbeat";

const DAY = 86_400_000;

function row(over: Partial<HeartbeatRow> & { id: string }): HeartbeatRow {
  return {
    name: over.id,
    slug: over.id,
    badge: "healthy",
    spark: [],
    daysIdle: 0,
    ageDays: 30,
    gmv7dPaise: 0,
    bills7d: 0,
    billsPrior7d: 0,
    voiceShare7d: null,
    ownerName: null,
    phone: null,
    trialEndsAt: null,
    ...over,
  };
}

function stalled(over: Partial<StalledOrder> & { id: string }): StalledOrder {
  return {
    vendorId: "v1",
    billNumber: `AWZ-20261204-${over.id}`,
    totalPaise: 1000,
    createdAt: new Date("2026-12-04T10:00:00Z"),
    source: "direct",
    stage: "not_started",
    payOnDelivery: false,
    status: "open",
    ...over,
  };
}

function counts(total: number, by: Partial<StageCounts["bySource"]> = {}): StageCounts {
  return { total, bySource: { instagram: 0, whatsapp: 0, direct: 0, other: 0, ...by } };
}

function funnelOf(views: OrderFunnel["views"], placed: StageCounts) {
  return { views, placed, started: counts(0), paid: counts(0) };
}

describe("todayStamp / istGreeting", () => {
  it("formats the stamp in IST", () => {
    expect(todayStamp(new Date("2026-12-05T08:08:00Z"))).toBe("Saturday, 05/12/2026 · 13:38 IST");
  });

  it("flips the IST day at 18:30 UTC", () => {
    const before = new Date("2026-12-04T18:29:59Z");
    const after = new Date("2026-12-04T18:30:00Z");
    expect(todayStamp(before)).toBe("Friday, 04/12/2026 · 23:59 IST");
    expect(istGreeting(before)).toBe("Good evening");
    expect(todayStamp(after)).toBe("Saturday, 05/12/2026 · 00:00 IST");
    expect(istGreeting(after)).toBe("Good morning");
  });

  it("switches greeting at 12:00 and 17:00 IST", () => {
    expect(istGreeting(new Date("2026-12-05T06:29:00Z"))).toBe("Good morning"); // 11:59
    expect(istGreeting(new Date("2026-12-05T06:30:00Z"))).toBe("Good afternoon"); // 12:00
    expect(istGreeting(new Date("2026-12-05T11:29:00Z"))).toBe("Good afternoon"); // 16:59
    expect(istGreeting(new Date("2026-12-05T11:30:00Z"))).toBe("Good evening"); // 17:00
  });
});

describe("periodRange", () => {
  // istDayStart lives in lib/admin-metrics (imports prisma), so build the instants by hand.
  const istMidnight = (ymd: string) => new Date(new Date(`${ymd}T00:00:00Z`).getTime() - 5.5 * 3_600_000);

  it("shows the last complete day, not the exclusive end", () => {
    expect(periodRange(istMidnight("2026-11-28"), istMidnight("2026-12-05"))).toBe("28/11–04/12");
  });

  it("covers 30 days across a month edge", () => {
    expect(periodRange(istMidnight("2026-11-05"), istMidnight("2026-12-05"))).toBe("05/11–04/12");
  });
});

describe("period parsing", () => {
  it("maps every input to a period", () => {
    expect(parseTodayPeriod(undefined)).toBe("7d");
    expect(parseTodayPeriod("30d")).toBe("30d");
    expect(parseTodayPeriod(["30d", "7d"])).toBe("30d");
    expect(parseTodayPeriod("bogus")).toBe("7d");
    expect(parseTodayPeriod("")).toBe("7d");
    expect(parseTodayPeriod([])).toBe("7d");
  });

  it("todayPeriodSchema falls back to 7d", () => {
    expect(todayPeriodSchema.parse("30d")).toBe("30d");
    expect(todayPeriodSchema.parse(30)).toBe("7d");
    expect(todayPeriodSchema.parse(null)).toBe("7d");
  });

  it("has the window lengths", () => {
    expect(TODAY_PERIOD_DAYS).toEqual({ "7d": ADMIN_METRICS_CONFIG.windowDays, "30d": 30 });
  });
});

describe("summarizeUnpaid", () => {
  it("is zeros for no orders", () => {
    expect(summarizeUnpaid([])).toEqual({ count: 0, totalPaise: 0, notStarted: 0, started: 0, payOnDelivery: 0 });
  });

  it("groups like stalledStageLabel for every stage and pay-on-delivery combination", () => {
    const label = {
      notStarted: "Didn't start paying",
      started: "Started paying, not paid",
      payOnDelivery: "Pay on delivery, not collected",
    };
    for (const stage of ["not_started", "started"] as const) {
      for (const payOnDelivery of [false, true]) {
        const o = stalled({ id: "x", stage, payOnDelivery });
        const s = summarizeUnpaid([o]);
        const group = stalledStageLabel(o);
        expect(s.count).toBe(1);
        expect(s.notStarted).toBe(group === label.notStarted ? 1 : 0);
        expect(s.started).toBe(group === label.started ? 1 : 0);
        expect(s.payOnDelivery).toBe(group === label.payOnDelivery ? 1 : 0);
        expect(s.notStarted + s.started + s.payOnDelivery).toBe(1);
      }
    }
  });

  it("sums paise exactly as integers", () => {
    const s = summarizeUnpaid([
      stalled({ id: "a", totalPaise: 46_500 }),
      stalled({ id: "b", totalPaise: 1_000, stage: "started" }),
      stalled({ id: "c", totalPaise: 17_000, stage: "started", payOnDelivery: true }),
    ]);
    expect(s).toEqual({ count: 3, totalPaise: 64_500, notStarted: 1, started: 1, payOnDelivery: 1 });
    expect(Number.isInteger(s.totalPaise)).toBe(true);
  });
});

describe("summarizeAtRisk", () => {
  const idle = ADMIN_METRICS_CONFIG.heartbeat.atRiskIdleDays;

  it("splits at-risk stores and ignores other badges", () => {
    const rows = [
      row({ id: "never", badge: "at_risk", daysIdle: null }),
      row({ id: "quiet13", badge: "at_risk", daysIdle: 13 }),
      row({ id: "quietEdge", badge: "at_risk", daysIdle: idle }),
      row({ id: "slow", badge: "at_risk", daysIdle: 2 }),
      row({ id: "watch", badge: "watch", daysIdle: 4 }),
      row({ id: "new", badge: "new", daysIdle: null }),
      row({ id: "ok", badge: "healthy" }),
    ];
    expect(summarizeAtRisk(rows)).toEqual({
      atRisk: 4,
      live: 7,
      neverPaid: 1,
      quiet: 2,
      quietMinDays: idle,
      slowing: 1,
    });
  });

  it("has no quietMinDays without quiet stores", () => {
    expect(summarizeAtRisk([row({ id: "a", badge: "at_risk", daysIdle: 1 })]).quietMinDays).toBeNull();
    expect(summarizeAtRisk([])).toEqual({ atRisk: 0, live: 0, neverPaid: 0, quiet: 0, quietMinDays: null, slowing: 0 });
  });
});

describe("freeAccessEnding", () => {
  const now = new Date("2026-12-05T08:08:00Z");
  const at = (ms: number) => new Date(now.getTime() + ms);

  it("keeps the window edge in and 1 ms past it out, soonest first", () => {
    const rows = [
      row({ id: "edge", name: "Edge", trialEndsAt: at(FREE_ACCESS_SOON_DAYS * DAY) }),
      row({ id: "over", name: "Over", trialEndsAt: at(FREE_ACCESS_SOON_DAYS * DAY + 1) }),
      row({ id: "soon", name: "Soon", trialEndsAt: at(5 * DAY) }),
      row({ id: "past", name: "Past", trialEndsAt: at(-1) }),
      row({ id: "now", name: "Now", trialEndsAt: at(0) }),
      row({ id: "paying", name: "Paying", trialEndsAt: null }),
    ];
    expect(freeAccessEnding(rows, now).map((e) => e.id)).toEqual(["soon", "edge"]);
  });

  it("honours a custom window and breaks ties by name", () => {
    const t = at(3 * DAY);
    const rows = [row({ id: "b", name: "B", trialEndsAt: t }), row({ id: "a", name: "A", trialEndsAt: t })];
    expect(freeAccessEnding(rows, now, 2)).toEqual([]);
    expect(freeAccessEnding(rows, now, 3).map((e) => e.id)).toEqual(["a", "b"]);
    expect(freeAccessEnding(rows, now, 3)[0]).toEqual({ id: "a", name: "A", slug: "a", endsAt: t });
  });
});

describe("newStoresWithin", () => {
  it("keeps stores younger than `days`, newest first", () => {
    const rows = [
      row({ id: "b", name: "B", ageDays: 3 }),
      row({ id: "old", ageDays: 7 }),
      row({ id: "today", ageDays: 0 }),
      row({ id: "a", name: "A", ageDays: 3 }),
    ];
    expect(newStoresWithin(rows, 7).map((r) => r.id)).toEqual(["today", "a", "b"]);
    expect(newStoresWithin(rows, 8).map((r) => r.id)).toContain("old");
  });
});

describe("funnelStages", () => {
  const placed = counts(10);
  const f = (views: OrderFunnel["views"]) => ({ ...funnelOf(views, placed), started: counts(6), paid: counts(4) });

  it("shows views only when counted for the whole window", () => {
    const full = funnelStages(f({ status: "full", since: new Date(0), counts: counts(100) }));
    expect(full.map((s) => [s.key, s.count])).toEqual([
      ["views", 100],
      ["placed", 10],
      ["started", 6],
      ["paid", 4],
    ]);
    for (const views of [
      { status: "partial", since: new Date(0), counts: counts(100) },
      { status: "unavailable" },
      { status: "not_started" },
    ] as const) {
      expect(funnelStages(f(views))[0]).toMatchObject({ key: "views", count: null });
    }
  });
});

describe("sourceConversions", () => {
  const fullViews = (by: Partial<StageCounts["bySource"]>, total: number) =>
    ({ status: "full", since: new Date(0), counts: counts(total, by) }) as const;
  const tw = (status: TripwireResult["status"], id: TripwireResult["id"] = "instagram"): TripwireResult => ({
    id,
    status,
    title: "",
    explanation: "",
    trackedDays: 7,
    requiredDays: 7,
  });

  it("hides Other while empty and computes the rate", () => {
    const out = sourceConversions(
      funnelOf(fullViews({ instagram: 50, whatsapp: 20, direct: 30 }, 100), counts(14, { instagram: 13, whatsapp: 1 })),
      [],
    );
    expect(out.map((s) => s.source)).toEqual(["instagram", "whatsapp", "direct"]);
    expect(out[0]).toMatchObject({ views: 50, orders: 13, rate: "26%", suspect: false });
    expect(out[2]).toMatchObject({ orders: 0, rate: "0%" });
  });

  it("shows Other once it has orders or views", () => {
    const withOrders = sourceConversions(funnelOf(fullViews({}, 0), counts(2, { other: 2 })), []);
    expect(withOrders.map((s) => s.source)).toContain("other");
    const withViews = sourceConversions(funnelOf(fullViews({ other: 5 }, 5), counts(0)), []);
    expect(withViews.find((s) => s.source === "other")).toMatchObject({ views: 5, rate: "0%" });
  });

  it("has no views or rate when views were not counted for the window", () => {
    const out = sourceConversions(
      funnelOf({ status: "partial", since: new Date(0), counts: counts(9, { direct: 9 }) }, counts(3, { direct: 3 })),
      [],
    );
    expect(out.find((s) => s.source === "direct")).toMatchObject({ views: null, orders: 3, rate: null });
  });

  it("marks only Instagram suspect, and only while its tripwire has fired", () => {
    const funnel = funnelOf(fullViews({ instagram: 5, whatsapp: 5 }, 10), counts(0));
    const fired = sourceConversions(funnel, [tw("fired")]);
    expect(fired.map((s) => s.suspect)).toEqual([true, false, false]);
    expect(sourceConversions(funnel, [tw("clear")]).some((s) => s.suspect)).toBe(false);
    expect(sourceConversions(funnel, [tw("waiting")]).some((s) => s.suspect)).toBe(false);
    expect(sourceConversions(funnel, []).some((s) => s.suspect)).toBe(false);
  });
});

describe("heartbeatPreview", () => {
  const rows: HeartbeatRow[] = [
    row({ id: "r1", badge: "at_risk", daysIdle: 12 }),
    row({ id: "n1", badge: "at_risk", daysIdle: null }),
    row({ id: "r2", badge: "at_risk", daysIdle: 9 }),
    row({ id: "n2", badge: "at_risk", daysIdle: null }),
    row({ id: "r3", badge: "at_risk", daysIdle: 8 }),
    row({ id: "w1", badge: "watch", daysIdle: null }),
    row({ id: "w2", badge: "watch", daysIdle: 4 }),
    row({ id: "w3", badge: "watch", daysIdle: 5 }),
  ];

  it("splits never-paid stores out of at risk only", () => {
    const p = heartbeatPreview(rows, "at_risk");
    expect(p.rows.map((r) => r.id)).toEqual(["r1", "r2", "r3"]);
    expect(p.neverPaid.map((r) => r.id)).toEqual(["n1", "n2"]);
  });

  it("keeps other badges whole, with a never-paid store in rows", () => {
    const p = heartbeatPreview(rows, "watch");
    expect(p.rows.map((r) => r.id)).toEqual(["w1", "w2", "w3"]);
    expect(p.neverPaid).toEqual([]);
  });

  it("limits rows (default 5) but not the never-paid group", () => {
    const many = Array.from({ length: 8 }, (_, i) => row({ id: `q${i}`, badge: "healthy" as HeartbeatBadge }));
    expect(heartbeatPreview(many, "healthy")).toMatchObject({ rows: expect.any(Array) });
    expect(heartbeatPreview(many, "healthy").rows).toHaveLength(HEARTBEAT_PREVIEW_LIMIT);
    expect(heartbeatPreview(many, "healthy", 2).rows).toHaveLength(2);
    const risk = Array.from({ length: 8 }, (_, i) => row({ id: `n${i}`, badge: "at_risk", daysIdle: null }));
    expect(heartbeatPreview(risk, "at_risk", 2)).toMatchObject({ rows: [] });
    expect(heartbeatPreview(risk, "at_risk", 2).neverPaid).toHaveLength(8);
  });
});

describe("namesPreview", () => {
  it("lists up to three names, then how many more", () => {
    expect(namesPreview([])).toBe("");
    expect(namesPreview(["A"])).toBe("A");
    expect(namesPreview(["A", "B", "C"])).toBe("A, B, C");
    expect(namesPreview(["A", "B", "C", "D"])).toBe("A, B, C +1");
    expect(namesPreview(["A", "B", "C", "D", "E", "F", "G"])).toBe("A, B, C +4");
    expect(namesPreview(["A", "B", "C"], 2)).toBe("A, B +1");
  });
});
