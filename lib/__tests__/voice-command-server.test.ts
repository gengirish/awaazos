import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/env", () => ({ env: {}, requireEnv: () => "test" }));

import { summarizeOrders, type BoardOrder } from "@/lib/drops-board";
import { countPlacedToday, countToCollect } from "@/lib/voice-command-server";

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

describe("voice command counts", () => {
  it("counts the IST day's live orders", () => {
    expect(countPlacedToday(ORDERS, NOW)).toBe(2);
  });

  it("counts the same orders the board's To collect adds up", () => {
    expect(countToCollect(ORDERS)).toBe(2);
    expect(summarizeOrders(ORDERS).pendingPaise).toBe(20_000);
  });
});
