import { describe, expect, it } from "vitest";

import { setAsideAtCount } from "@/lib/inventory-server";

/** lib/inventory.ts rule 2b, checked per line against its own item's count. */
describe("setAsideAtCount", () => {
  const counted = new Date("2026-12-19T12:00:00Z");
  const before = new Date("2026-12-19T11:00:00Z");
  const after = new Date("2026-12-19T13:00:00Z");

  it("an order placed after the count was never on that shelf", () => {
    expect(setAsideAtCount({ createdAt: after, fulfilmentStatus: "PLACED", deliveredAt: null }, counted)).toBe(false);
  });

  it("placed by the count and not handed over: set aside", () => {
    expect(setAsideAtCount({ createdAt: before, fulfilmentStatus: "PLACED", deliveredAt: null }, counted)).toBe(true);
    expect(setAsideAtCount({ createdAt: counted, fulfilmentStatus: "CONFIRMED", deliveredAt: null }, counted)).toBe(true);
  });

  it("handed over after the count: it was on the shelf the count included", () => {
    expect(setAsideAtCount({ createdAt: before, fulfilmentStatus: "DELIVERED", deliveredAt: after }, counted)).toBe(true);
  });

  it("handed over by the count, or delivered before the stamp existed: not set aside", () => {
    expect(setAsideAtCount({ createdAt: before, fulfilmentStatus: "DELIVERED", deliveredAt: before }, counted)).toBe(false);
    expect(setAsideAtCount({ createdAt: before, fulfilmentStatus: "DELIVERED", deliveredAt: counted }, counted)).toBe(false);
    expect(setAsideAtCount({ createdAt: before, fulfilmentStatus: "DELIVERED", deliveredAt: null }, counted)).toBe(false);
  });

  it("a NULL status counts only through deliveredAt, like Prisma's `not` (a plain <>)", () => {
    expect(setAsideAtCount({ createdAt: before, fulfilmentStatus: null, deliveredAt: null }, counted)).toBe(false);
    expect(setAsideAtCount({ createdAt: before, fulfilmentStatus: null, deliveredAt: after }, counted)).toBe(true);
  });
});
