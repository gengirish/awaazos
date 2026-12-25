import { describe, expect, it } from "vitest";

import { sellerStoreViews } from "@/lib/seller-store-views";

const windowStart = new Date("2026-12-15T18:30:00.000Z"); // 16/12/2026 00:00 IST
const none = { instagram: 0, whatsapp: 0, direct: 0, other: 0 };

describe("sellerStoreViews", () => {
  it("says how often the store was opened, sources biggest first, zeros left out", () => {
    const v = sellerStoreViews({
      bySource: { instagram: 30, whatsapp: 1200, direct: 4, other: 0 },
      lastDay: 5,
      since: new Date("2026-11-01T00:00:00.000Z"),
      windowStart,
    });
    expect(v.total).toBe(1234);
    expect(v.headline).toBe("Your store was opened 1,234 times in the last 7 days");
    expect(v.sources).toBe("WhatsApp 1,200 · Instagram 30 · Link or QR 4");
    expect(v.today).toBe("5 today");
    expect(v.countedSince).toBeNull();
  });

  it("reads naturally for one and two", () => {
    expect(sellerStoreViews({ bySource: { ...none, direct: 1 }, lastDay: 0, since: null, windowStart }).headline).toBe(
      "Your store was opened once in the last 7 days",
    );
    expect(sellerStoreViews({ bySource: { ...none, other: 2 }, lastDay: 0, since: null, windowStart }).sources).toBe(
      "Facebook and others 2",
    );
  });

  it("says nobody, with no sources and no today, when nothing was counted", () => {
    const v = sellerStoreViews({ bySource: none, lastDay: 0, since: null, windowStart });
    expect(v).toEqual({
      total: 0,
      headline: "Nobody opened your store in the last 7 days",
      sources: null,
      today: null,
      countedSince: null,
    });
  });

  it("notes when counting began inside the window", () => {
    const since = new Date("2026-12-18T09:00:00.000Z");
    expect(sellerStoreViews({ bySource: { ...none, instagram: 3 }, lastDay: 0, since, windowStart }).countedSince).toEqual(
      since,
    );
  });
});
