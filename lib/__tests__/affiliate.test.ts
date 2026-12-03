import { describe, expect, it } from "vitest";

import {
  AFFILIATE_COOKIE_DAYS,
  affiliateBalance,
  affiliateCreateSchema,
  affiliatePayoutSchema,
  affiliateTermsText,
  bpsToPercentText,
  decodeViaCookie,
  encodeViaCookie,
  parseAffiliateCode,
  parsePercentToBps,
  pickSignUpSource,
  safeAffiliateRedirect,
  suggestAffiliateCode,
} from "@/lib/affiliate";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 2, 6, 0);

describe("parsePercentToBps", () => {
  it("reads whole and decimal percentages as basis points", () => {
    expect(parsePercentToBps("20")).toBe(2000);
    expect(parsePercentToBps("12.5")).toBe(1250);
    expect(parsePercentToBps("7.25")).toBe(725);
    expect(parsePercentToBps(" 15% ")).toBe(1500);
    expect(parsePercentToBps("0.01")).toBe(1);
    expect(parsePercentToBps("50")).toBe(5000);
  });

  it("refuses zero, over the cap, three decimals and junk", () => {
    for (const bad of ["0", "0.00", "50.01", "60", "12.345", "-5", "abc", "", "1e2", "12."]) {
      expect(parsePercentToBps(bad), bad).toBeNull();
    }
  });

  it("round-trips through bpsToPercentText", () => {
    for (const bps of [1, 50, 725, 1250, 2000, 5000]) {
      expect(parsePercentToBps(bpsToPercentText(bps))).toBe(bps);
    }
    expect(bpsToPercentText(1250)).toBe("12.5");
    expect(bpsToPercentText(2000)).toBe("20");
  });
});

describe("affiliateTermsText", () => {
  it("names the share and the duration", () => {
    expect(affiliateTermsText({ shareBps: 2000, shareMonths: 12 })).toBe("20% for 12 months");
    expect(affiliateTermsText({ shareBps: 2500, shareMonths: 1 })).toBe("25% for 1 month");
    expect(affiliateTermsText({ shareBps: 1500, shareMonths: null })).toBe("15% for as long as the store pays");
  });
});

describe("codes", () => {
  it("accepts lowercase letters, digits and single inner hyphens", () => {
    expect(parseAffiliateCode("Priya-Kitchens")).toBe("priya-kitchens");
    expect(parseAffiliateCode("ab")).toBeNull();
    expect(parseAffiliateCode("-abc")).toBeNull();
    expect(parseAffiliateCode("abc-")).toBeNull();
    expect(parseAffiliateCode("a--b")).toBeNull();
    expect(parseAffiliateCode("a.b.c")).toBeNull();
    expect(parseAffiliateCode("x".repeat(41))).toBeNull();
  });

  it("suggests one from a name", () => {
    expect(suggestAffiliateCode("Priya's Kitchen Club!")).toBe("priyas-kitchen-club");
  });
});

describe("the awz_via cookie", () => {
  it("round-trips the code and open time", () => {
    expect(decodeViaCookie(encodeViaCookie("priya", NOW), NOW + DAY_MS)).toEqual({ code: "priya", at: NOW });
  });

  it("expires after the window and refuses junk or the future", () => {
    const value = encodeViaCookie("priya", NOW);
    expect(decodeViaCookie(value, NOW + (AFFILIATE_COOKIE_DAYS + 1) * DAY_MS)).toBeNull();
    expect(decodeViaCookie(encodeViaCookie("priya", NOW + 2 * DAY_MS), NOW)).toBeNull();
    for (const bad of [null, "", "priya", ".123", "priya.", "priya.abc", "PR!YA.123", "ab.123"]) {
      expect(decodeViaCookie(bad, NOW), String(bad)).toBeNull();
    }
  });
});

describe("safeAffiliateRedirect", () => {
  it("keeps a path on our own site", () => {
    expect(safeAffiliateRedirect("/v/kitchen-cutoff?utm_source=ig")).toBe("/v/kitchen-cutoff?utm_source=ig");
    expect(safeAffiliateRedirect("/pricing")).toBe("/pricing");
  });

  it("sends anything else to the landing page", () => {
    const bad = [
      null,
      "",
      "https://evil.example",
      "//evil.example",
      "/\\evil.example",
      "evil",
      "/go/other",
      "/api/me",
      "/x\n",
      "/" + "a".repeat(200),
    ];
    for (const to of bad) {
      expect(safeAffiliateRedirect(to), String(to)).toBe("/");
    }
  });
});

describe("pickSignUpSource", () => {
  const both = (referrerOpenedAt: number | undefined, partnerOpenedAt: number) =>
    pickSignUpSource({ hasReferrer: true, referrerOpenedAt, hasPartner: true, partnerOpenedAt });

  it("takes whichever link was opened last when both are valid", () => {
    expect(both(100, 200)).toBe("partner");
    expect(both(300, 200)).toBe("referrer");
  });

  it("treats a store code with no open time as older, and a tie as the store's", () => {
    expect(both(undefined, 1)).toBe("partner");
    expect(both(200, 200)).toBe("referrer");
  });

  it("uses whichever one is there", () => {
    expect(pickSignUpSource({ hasReferrer: false, referrerOpenedAt: null, hasPartner: true, partnerOpenedAt: 1 })).toBe(
      "partner",
    );
    expect(pickSignUpSource({ hasReferrer: true, referrerOpenedAt: null, hasPartner: false, partnerOpenedAt: 0 })).toBe(
      "referrer",
    );
    expect(
      pickSignUpSource({ hasReferrer: false, referrerOpenedAt: null, hasPartner: false, partnerOpenedAt: 0 }),
    ).toBeNull();
  });
});

describe("affiliateBalance", () => {
  const now = new Date(NOW);
  const line = (daysAgo: number, sharePaise: number) => ({ at: new Date(NOW - daysAgo * DAY_MS), sharePaise });

  it("holds the last 30 days and takes payouts off the rest", () => {
    const b = affiliateBalance([line(60, 12_980), line(31, 12_980), line(5, 12_980)], [{ grossPaise: 12_980 }], now);
    expect(b).toEqual({ earnedPaise: 38_940, heldPaise: 12_980, paidPaise: 12_980, payablePaise: 12_980 });
  });

  it("can go negative after a payout when earnings drop out", () => {
    expect(affiliateBalance([], [{ grossPaise: 5_000 }], now).payablePaise).toBe(-5_000);
  });
});

describe("admin input", () => {
  it("turns the share text into basis points and keeps months or no end", () => {
    const parsed = affiliateCreateSchema.parse({
      code: "Priya-K",
      name: " Priya ",
      email: "Priya@Example.com",
      phone: "+91 98765 43210",
      sharePercent: "22.5",
      shareMonths: null,
    });
    expect(parsed).toMatchObject({
      code: "priya-k",
      name: "Priya",
      email: "priya@example.com",
      phone: "+919876543210",
      sharePercent: 2250,
      shareMonths: null,
      note: null,
    });
  });

  it("refuses months outside 1 to 60 and a share over 50%", () => {
    const base = { code: "abc", name: "A", sharePercent: "20", shareMonths: 12 };
    expect(affiliateCreateSchema.safeParse({ ...base, shareMonths: 0 }).success).toBe(false);
    expect(affiliateCreateSchema.safeParse({ ...base, shareMonths: 61 }).success).toBe(false);
    expect(affiliateCreateSchema.safeParse({ ...base, sharePercent: "51" }).success).toBe(false);
    expect(affiliateCreateSchema.safeParse(base).success).toBe(true);
  });

  it("reads payout rupees as paise and refuses TDS at or over the amount", () => {
    const base = { grossRupees: "1,297.60", method: "upi", reference: "UTR123456", paidOn: "2026-12-05" };
    expect(affiliatePayoutSchema.parse(base)).toMatchObject({ grossRupees: 129_760, tdsRupees: 0 });
    expect(affiliatePayoutSchema.parse({ ...base, tdsRupees: "25.95" }).tdsRupees).toBe(2_595);
    expect(affiliatePayoutSchema.safeParse({ ...base, tdsRupees: "1297.60" }).success).toBe(false);
    expect(affiliatePayoutSchema.safeParse({ ...base, grossRupees: "0" }).success).toBe(false);
    expect(affiliatePayoutSchema.safeParse({ ...base, grossRupees: "12.345" }).success).toBe(false);
  });
});
