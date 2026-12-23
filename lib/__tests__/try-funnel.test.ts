import { beforeEach, describe, expect, it, vi } from "vitest";

/** In-memory stand-in for the Upstash pipeline: the commands try-funnel uses. */
const hashes = new Map<string, Map<string, number>>();
const ttl = new Map<string, number>();
let failExec = false;
let kvAvailable = true;

function pipeline() {
  const ops: (() => unknown)[] = [];
  const p = {
    hincrby(key: string, field: string, by: number) {
      ops.push(() => {
        const h = hashes.get(key) ?? new Map<string, number>();
        h.set(field, (h.get(field) ?? 0) + by);
        hashes.set(key, h);
        return h.get(field);
      });
      return p;
    },
    expire(key: string, seconds: number) {
      ops.push(() => ttl.set(key, seconds));
      return p;
    },
    hgetall(key: string) {
      // Upstash may hand numbers back as strings.
      ops.push(() => {
        const h = hashes.get(key);
        return h ? Object.fromEntries([...h].map(([f, n]) => [f, String(n)])) : null;
      });
      return p;
    },
    async exec() {
      if (failExec) throw new Error("upstash down");
      return ops.map((op) => op());
    },
  };
  return p;
}

const pending: Promise<unknown>[] = [];
vi.mock("@vercel/functions", () => ({ waitUntil: (p: Promise<unknown>) => pending.push(p) }));
vi.mock("@/lib/kv", () => ({ getKv: () => (kvAvailable ? { pipeline } : null) }));

import { countTryEvent, readTryFunnel, tryFunnelKey } from "@/lib/try-funnel";

const DAY = 86_400_000;
/** 17/12/2026 00:00 IST. */
const TODAY_IST = new Date("2026-12-16T18:30:00.000Z");

async function flush() {
  await Promise.all(pending.splice(0));
}

beforeEach(() => {
  hashes.clear();
  ttl.clear();
  failExec = false;
  kvAvailable = true;
});

describe("tryFunnelKey", () => {
  it("keys by IST calendar day", () => {
    expect(tryFunnelKey(new Date(TODAY_IST.getTime() - 1))).toBe("try:funnel:v1:20261216");
    expect(tryFunnelKey(TODAY_IST)).toBe("try:funnel:v1:20261217");
  });
});

describe("countTryEvent → readTryFunnel", () => {
  it("adds up each event over the days read and keeps 60 days", async () => {
    const yesterday = new Date(TODAY_IST.getTime() - DAY + 3_600_000);
    countTryEvent("try_page_view", yesterday);
    countTryEvent("try_page_view", TODAY_IST);
    countTryEvent("generate_started", TODAY_IST);
    countTryEvent("try_page_view", new Date(TODAY_IST.getTime() + DAY)); // tomorrow: not read
    await flush();

    expect(await readTryFunnel([new Date(TODAY_IST.getTime() - DAY), TODAY_IST])).toEqual({
      try_page_view: 2,
      offer_page_view: 0,
      generate_started: 1,
      edit_saved: 0,
      share_tapped: 0,
      claim_started: 0,
    });
    expect(ttl.get(tryFunnelKey(TODAY_IST))).toBe(60 * 24 * 60 * 60);
  });

  it("ignores fields that aren't a known event", async () => {
    hashes.set(tryFunnelKey(TODAY_IST), new Map([["claim_started", 2], ["junk", 9]]));
    expect((await readTryFunnel([TODAY_IST]))?.claim_started).toBe(2);
  });

  it("does nothing without KV and reads null", async () => {
    kvAvailable = false;
    countTryEvent("try_page_view", TODAY_IST);
    expect(pending).toHaveLength(0);
    expect(await readTryFunnel([TODAY_IST])).toBeNull();
  });

  it("swallows a failed write and reads null on a failed read", async () => {
    failExec = true;
    countTryEvent("try_page_view", TODAY_IST);
    await expect(flush()).resolves.toBeUndefined();
    expect(await readTryFunnel([TODAY_IST])).toBeNull();
  });
});
