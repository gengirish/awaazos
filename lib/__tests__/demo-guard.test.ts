import { describe, expect, it } from "vitest";

import {
  assertDemoCanTransact,
  DEMO_STORE_ERROR,
  DEMO_STORE_MESSAGE,
  DemoStoreError,
  demoStoreResponse,
  isDemoExpired,
  notExpiredDemoWhere,
} from "@/lib/demo-guard";

const NOW = new Date("2026-12-04T10:00:00.000Z");

describe("isDemoExpired", () => {
  it("is false for a real store, whatever the date column says", () => {
    expect(isDemoExpired({ isDemo: false, demoExpiresAt: null }, NOW)).toBe(false);
    expect(isDemoExpired({ isDemo: false, demoExpiresAt: new Date(NOW.getTime() - 1) }, NOW)).toBe(false);
  });

  it("never expires a demo store without a date", () => {
    expect(isDemoExpired({ isDemo: true, demoExpiresAt: null }, NOW)).toBe(false);
    expect(isDemoExpired({ isDemo: true }, NOW)).toBe(false);
  });

  it("expires at the instant, not after", () => {
    expect(isDemoExpired({ isDemo: true, demoExpiresAt: new Date(NOW.getTime() + 1) }, NOW)).toBe(false);
    expect(isDemoExpired({ isDemo: true, demoExpiresAt: NOW }, NOW)).toBe(true);
    expect(isDemoExpired({ isDemo: true, demoExpiresAt: new Date(NOW.getTime() - 1) }, NOW)).toBe(true);
  });
});

describe("assertDemoCanTransact", () => {
  it("lets a real store through", () => {
    expect(() => assertDemoCanTransact({ isDemo: false })).not.toThrow();
  });

  it("throws a typed 403 for a demo store", () => {
    let caught: unknown;
    try {
      assertDemoCanTransact({ isDemo: true });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(DemoStoreError);
    expect((caught as DemoStoreError).status).toBe(403);
    expect((caught as DemoStoreError).message).toBe(DEMO_STORE_ERROR);
  });
});

describe("demoStoreResponse", () => {
  it("is a 403 with the demo_store code and the owner-facing message", async () => {
    const res = demoStoreResponse();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "demo_store", message: DEMO_STORE_MESSAGE });
    expect(DEMO_STORE_MESSAGE).toContain("claims it");
  });
});

describe("notExpiredDemoWhere", () => {
  it("keeps stores with no expiry or an expiry still ahead", () => {
    expect(notExpiredDemoWhere(NOW)).toEqual({
      OR: [{ demoExpiresAt: null }, { demoExpiresAt: { gt: NOW } }],
    });
  });
});
