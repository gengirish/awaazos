import { describe, expect, it } from "vitest";

import { ONE_DECIMAL, changeToneClass, formatVoiceShare } from "@/lib/admin-format";
import { describeChange } from "@/lib/admin-metric-change";
import { ADMIN_METRICS_CONFIG } from "@/lib/admin-metrics-config";
import { formatINR, sumPaise } from "@/lib/currency";

describe("admin-format", () => {
  it("prints one decimal, en-IN", () => {
    expect(ONE_DECIMAL.format(0.4)).toBe("0.4");
    expect(ONE_DECIMAL.format(2)).toBe("2.0");
    expect(ONE_DECIMAL.format(1234.56)).toBe("1,234.6");
  });

  it("prints a 0-1 share as a one-decimal percent", () => {
    expect(formatVoiceShare(0)).toBe("0.0%");
    expect(formatVoiceShare(8 / 25)).toBe("32.0%");
    expect(formatVoiceShare(1)).toBe("100.0%");
  });

  it("maps a change's tone to a status token", () => {
    expect(changeToneClass({ tone: "up" })).toBe("text-success");
    expect(changeToneClass({ tone: "down" })).toBe("text-destructive");
    expect(changeToneClass({ tone: "flat" })).toBe("text-muted-foreground");
  });

  it("formats Today's paise totals with Indian grouping and no float drift", () => {
    const total = sumPaise([46_500, 17_000, 1_000, 17_000, 24_000, 8_000]);
    expect(Number.isInteger(total)).toBe(true);
    expect(formatINR(total)).toBe("₹1,135.00");
    expect(formatINR(1_601_400)).toBe("₹16,014.00");
    expect(formatINR(1_234_567_89)).toBe("₹12,34,567.89");
  });

  it("labels a GMV fall below the small base in rupees, as /admin/metrics does", () => {
    const change = describeChange(569_500, 593_500, ADMIN_METRICS_CONFIG.smallBase.gmvPaise, { kind: "paise" });
    expect(change.smallBase).toBe(true);
    expect(change.label).toContain("240.00");
    expect(changeToneClass(change)).toBe("text-destructive");
  });
});
