import { describe, expect, it } from "vitest";

import {
  CHOOSE_OTHERS,
  CHOOSE_US,
  COMPARE_CHECKED_ON,
  COMPARE_COLUMNS,
  COMPARE_ROWS,
  COMPARE_SOURCES,
} from "@/lib/compare-counter-billing";
import { BRAND_NAME } from "@/lib/brand";
import { formatINRCompact } from "@/lib/currency";
import { subscriptionBasePaise } from "@/lib/subscription";

describe("compare counter billing", () => {
  it("fills every cell of every row", () => {
    for (const row of COMPARE_ROWS) {
      for (const col of COMPARE_COLUMNS) {
        expect(row.cells[col.id]?.trim(), `${row.label} / ${col.id}`).toBeTruthy();
      }
    }
  });

  it("puts us first, under the brand name", () => {
    expect(COMPARE_COLUMNS[0]).toMatchObject({ id: "us", name: BRAND_NAME });
  });

  it("reads our price from the plan, not a literal", () => {
    const price = COMPARE_ROWS.find((r) => r.label === "Price");
    expect(price?.cells.us).toContain(formatINRCompact(subscriptionBasePaise("STARTER", "monthly")));
    expect(price?.cells.us).toContain(formatINRCompact(subscriptionBasePaise("STARTER", "yearly")));
  });

  it("keeps the reasons to choose someone else (rule 3)", () => {
    expect(CHOOSE_OTHERS.length).toBeGreaterThanOrEqual(2);
    expect(CHOOSE_US.length).toBeGreaterThanOrEqual(2);
  });

  it("cites only the companies' own https pages (rule 1)", () => {
    expect(COMPARE_SOURCES.length).toBeGreaterThan(0);
    for (const s of COMPARE_SOURCES) {
      const url = new URL(s.url);
      expect(url.protocol).toBe("https:");
      expect(url.hostname).toMatch(/(^|\.)(petpooja\.com|razorpay\.com)$/);
    }
  });

  it("has a real check date that is not in the future", () => {
    expect(COMPARE_CHECKED_ON).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const checked = new Date(`${COMPARE_CHECKED_ON}T00:00:00+05:30`);
    expect(Number.isNaN(checked.getTime())).toBe(false);
    expect(checked.getTime()).toBeLessThanOrEqual(Date.now());
  });
});
