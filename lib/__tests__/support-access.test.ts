import { describe, expect, it } from "vitest";

import { supportStatus } from "@/lib/settings-overview";
import {
  DEFAULT_SUPPORT_ACCESS_HOURS,
  grantEndsAt,
  grantIsLive,
  isSupportAccessHours,
  SUPPORT_ACCESS_HOURS,
  SUPPORT_ACCESS_RETENTION_DAYS,
  supportAccessHoursLabel,
  supportAccessRetentionCutoff,
  supportViewLabel,
  SUPPORT_VIEWS,
} from "@/lib/support-access";

const NOW = new Date("2026-11-24T10:00:00.000Z");
const HOUR = 60 * 60 * 1000;

describe("support access durations (rule 2)", () => {
  it("offers 24 hours and 7 days, 24 hours first", () => {
    expect([...SUPPORT_ACCESS_HOURS]).toEqual([24, 168]);
    expect(DEFAULT_SUPPORT_ACCESS_HOURS).toBe(24);
    expect(supportAccessHoursLabel(24)).toBe("24 hours");
    expect(supportAccessHoursLabel(168)).toBe("7 days");
  });

  it("accepts only those two", () => {
    expect(isSupportAccessHours(24)).toBe(true);
    expect(isSupportAccessHours(168)).toBe(true);
    for (const bad of [0, 1, 48, 169, 720, "24", null, undefined]) expect(isSupportAccessHours(bad)).toBe(false);
  });

  it("ends that long from now", () => {
    expect(grantEndsAt(24, NOW).getTime()).toBe(NOW.getTime() + 24 * HOUR);
    expect(grantEndsAt(168, NOW).getTime()).toBe(NOW.getTime() + 168 * HOUR);
  });
});

describe("grantIsLive (rule 3)", () => {
  const endsAt = new Date(NOW.getTime() + HOUR);

  it("is live before its end and not turned off", () => {
    expect(grantIsLive({ endsAt, revokedAt: null }, NOW)).toBe(true);
  });

  it("is over at its end exactly, and after", () => {
    expect(grantIsLive({ endsAt, revokedAt: null }, endsAt)).toBe(false);
    expect(grantIsLive({ endsAt, revokedAt: null }, new Date(endsAt.getTime() + 1))).toBe(false);
  });

  it("is over once turned off, even before its end", () => {
    expect(grantIsLive({ endsAt, revokedAt: NOW }, NOW)).toBe(false);
  });
});

describe("retention (rule 6)", () => {
  it("keeps a year", () => {
    expect(SUPPORT_ACCESS_RETENTION_DAYS).toBe(365);
    expect(supportAccessRetentionCutoff(NOW).getTime()).toBe(NOW.getTime() - 365 * 24 * HOUR);
  });
});

describe("supportViewLabel", () => {
  it("names every screen, and an unknown one as the store", () => {
    for (const view of SUPPORT_VIEWS) expect(supportViewLabel(view)).not.toBe("your store");
    expect(supportViewLabel("menu")).toBe("your {catalogue}");
    expect(supportViewLabel("something-new")).toBe("your store");
  });
});

describe("supportStatus", () => {
  it("says until when it is on, and Off otherwise", () => {
    expect(supportStatus("25/11/2026, 15:30")).toEqual({ text: "On until 25/11/2026, 15:30", on: true });
    expect(supportStatus(null)).toEqual({ text: "Off", on: false });
  });
});
