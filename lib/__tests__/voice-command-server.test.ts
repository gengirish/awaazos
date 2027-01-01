import { describe, expect, it, vi } from "vitest";

// Any read is counted and rejects, as a Prisma call does (a promise, never a synchronous throw).
const dbRead = vi.hoisted(() => vi.fn(async () => Promise.reject(new Error("read"))));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy({}, { get: () => new Proxy({}, { get: () => dbRead }) }),
}));
vi.mock("@/lib/env", () => ({ env: {}, requireEnv: () => "test" }));

import { summarizeOrders, type BoardOrder } from "@/lib/drops-board";
import { countPlacedToday, countToCollect } from "@/lib/voice-command-server";
import type { VoiceEntryCommand } from "@/lib/voice-entry";
import { proposeVoiceEntry } from "@/lib/voice-entry-server";

type Row = Pick<BoardOrder, "createdAt" | "displayState" | "bucket" | "paymentStatus" | "totalPaise">;

// 01:00 IST on 1 January 2027: still 31 December in UTC.
const NOW = new Date("2026-12-31T19:30:00.000Z");
const order = (over: Partial<Row>): Row => ({
  createdAt: "2026-12-31T19:00:00.000Z",
  displayState: "PAY_ON_DELIVERY",
  bucket: "preparing",
  paymentStatus: "PENDING",
  totalPaise: 10_000,
  ...over,
});

const ORDERS: Row[] = [
  order({}),
  order({ paymentStatus: "PAID" }),
  order({ createdAt: "2026-12-31T18:00:00.000Z" }), // 23:30 IST the day before
  order({ displayState: "CANCELLED", bucket: "done" }),
  order({ displayState: "EXPIRED", bucket: "done" }),
  order({ displayState: "AWAITING_PAYMENT", bucket: "awaiting_online" }),
];

describe("proposeVoiceEntry", () => {
  it("refuses a cashier before reading anything", async () => {
    const commands: VoiceEntryCommand[] = [
      { kind: "expense", amountPaise: 50_000, category: "rent", note: null, day: "today", monthly: false },
      { kind: "bought", names: ["samosa"], qty: 1, amountPaise: 100, per: "each", note: null, day: "today" },
      { kind: "price_change", names: ["samosa"], pricePaise: 2_500 },
      { kind: "offer_start", percent: 10, names: null, until: null },
      { kind: "offer_switch", on: false, names: [] },
    ];
    for (const command of commands) {
      dbRead.mockClear();
      const who = { vendor: { id: "v1", stallType: null }, role: "CASHIER" } as const;
      expect(await proposeVoiceEntry(who, command, "en-IN"), command.kind).toMatchObject({
        text: "Only the store's owner or manager can do that.",
        proposals: [],
      });
      expect(dbRead, command.kind).not.toHaveBeenCalled();
      await expect(proposeVoiceEntry({ ...who, role: "MANAGER" }, command, "en-IN")).rejects.toThrow("read");
    }
  });
});

describe("voice command counts", () => {
  it("counts the IST day's live orders", () => {
    expect(countPlacedToday(ORDERS, NOW)).toBe(2);
  });

  it("counts the same orders the board's To collect adds up", () => {
    expect(countToCollect(ORDERS)).toBe(2);
    expect(summarizeOrders(ORDERS).pendingPaise).toBe(20_000);
  });
});
