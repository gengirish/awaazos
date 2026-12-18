import { describe, expect, it } from "vitest";

import {
  AFFILIATE_COOKIE_DAYS,
  AFFILIATE_PAYOUT_MIN_PAISE,
  AFFILIATE_ERROR_FIELD,
  AFFILIATE_ERROR_TEXT,
  AFFILIATE_FIELD_TEXT,
  ARCHIVE_BLOCKED_TEXT,
  archiveBlock,
  affiliateBalance,
  affiliateCreateSchema,
  affiliateFieldErrors,
  affiliateLinkTo,
  affiliatePayoutSchema,
  affiliateTermsText,
  affiliateUpdateSchema,
  bpsToPercentText,
  decodeViaCookie,
  encodeViaCookie,
  parseAffiliateCode,
  parsePercentToBps,
  parseShareMonths,
  parseSharePercent,
  pickSignUpSource,
  normalisePartnerPhone,
  partnerHasMoneyDue,
  partnerOnMainList,
  partnerStoreStatus,
  plausiblePartnerLinkToken,
  payoutBelowMinimumText,
  payoutBlock,
  payoutOverPayableText,
  PAYOUT_ERROR_FIELD,
  PAYOUT_FIELD_TEXT,
  sharePercentError,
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

describe("parseSharePercent (D3, D5)", () => {
  it("takes the boundaries and a decimal comma", () => {
    expect(parseSharePercent("0.01")).toEqual({ ok: true, bps: 1 });
    expect(parseSharePercent("50")).toEqual({ ok: true, bps: 5000 });
    expect(parseSharePercent("50.00")).toEqual({ ok: true, bps: 5000 });
    expect(parseSharePercent("12,5")).toEqual({ ok: true, bps: 1250 });
    expect(parseSharePercent(" 7,25 % ")).toEqual({ ok: true, bps: 725 });
    expect(parseSharePercent(".5")).toEqual({ ok: true, bps: 50 });
    expect(parseSharePercent("020")).toEqual({ ok: true, bps: 2000 });
  });

  it("says out of range before too many decimals", () => {
    for (const bad of ["50.01", "75.555", "-5", "0", "0.00", "0.001", "50.001", "51", "1000", "abc", "12.", "1e2", "1,2,3", "1,234.5", "-"]) {
      expect(parseSharePercent(bad), bad).toEqual({ ok: false, reason: "range" });
    }
    for (const bad of ["33.333", "12.500", "12,555"]) {
      expect(parseSharePercent(bad), bad).toEqual({ ok: false, reason: "decimals" });
    }
    expect(parseSharePercent("  ")).toEqual({ ok: false, reason: "empty" });
  });

  it("gives each reason its own message", () => {
    expect(sharePercentError("50.01")).toBe("Share must be between 0.01 and 50.");
    expect(sharePercentError("abc")).toBe("Share must be between 0.01 and 50.");
    expect(sharePercentError("33.333")).toBe("Use at most two decimals.");
    expect(sharePercentError("")).toBe("Enter a share.");
    expect(sharePercentError("12,5")).toBeNull();
  });
});

describe("parseShareMonths", () => {
  it("takes whole numbers 1 to 60, as a number or text", () => {
    expect(parseShareMonths(1)).toEqual({ ok: true, months: 1 });
    expect(parseShareMonths(60)).toEqual({ ok: true, months: 60 });
    expect(parseShareMonths(" 12 ")).toEqual({ ok: true, months: 12 });
  });

  it("refuses 0, 61, fractions and junk, and tells empty apart", () => {
    for (const bad of [0, 61, -1, 1.5, Number.NaN, "0", "61", "1.5", "abc", "-3"]) {
      expect(parseShareMonths(bad), String(bad)).toEqual({ ok: false, reason: "range" });
    }
    expect(parseShareMonths("")).toEqual({ ok: false, reason: "empty" });
  });
});

describe("partner form fields (D3, D4)", () => {
  const base = { code: "priya-club", name: "Priya", sharePercent: "20", shareMonths: 12 };
  const errorsFor = (input: Record<string, unknown>) => {
    const r = affiliateCreateSchema.safeParse({ ...base, ...input });
    return r.success ? {} : affiliateFieldErrors(r.error.issues);
  };

  it("puts each message on its own field", () => {
    expect(errorsFor({ sharePercent: "75.555" })).toEqual({ sharePercent: AFFILIATE_FIELD_TEXT.shareRange });
    expect(errorsFor({ sharePercent: "33.333" })).toEqual({ sharePercent: AFFILIATE_FIELD_TEXT.shareDecimals });
    for (const m of [0, 61, "0", "", "abc"]) {
      expect(errorsFor({ shareMonths: m }), String(m)).toEqual({ shareMonths: AFFILIATE_FIELD_TEXT.months });
    }
    expect(errorsFor({ shareMonths: undefined })).toEqual({ shareMonths: AFFILIATE_FIELD_TEXT.months });
    expect(errorsFor({ email: "not-an-email" })).toEqual({ email: AFFILIATE_FIELD_TEXT.email });
    expect(errorsFor({ phone: "98765" })).toEqual({ phone: AFFILIATE_FIELD_TEXT.phone });
    expect(errorsFor({ name: "   " })).toEqual({ name: AFFILIATE_FIELD_TEXT.nameEmpty });
    expect(errorsFor({ name: "x".repeat(81) })).toEqual({ name: AFFILIATE_FIELD_TEXT.nameLong });
    expect(errorsFor({ code: "" })).toEqual({ code: AFFILIATE_FIELD_TEXT.codeEmpty });
    expect(errorsFor({ code: "ab" })).toEqual({ code: AFFILIATE_FIELD_TEXT.code });
    expect(errorsFor({ code: "a_b_c" })).toEqual({ code: AFFILIATE_FIELD_TEXT.code });
  });

  it("reports every bad field at once", () => {
    expect(Object.keys(errorsFor({ name: "", email: "x", phone: "1", sharePercent: "0", shareMonths: 0 })).sort()).toEqual(
      ["email", "name", "phone", "shareMonths", "sharePercent"],
    );
  });

  it("normalises every way an Indian mobile is written to E.164", () => {
    for (const p of ["98765 43210", "+91 98765-43210", "09876543210", "919876543210", "+919876543210"]) {
      expect(affiliateCreateSchema.parse({ ...base, phone: p }).phone, p).toBe("+919876543210");
    }
    // Landline-style and short numbers aren't mobiles.
    for (const p of ["98765", "1234567890", "+91 12345 67890", "+1 415 555 0100"]) {
      expect(errorsFor({ phone: p }), p).toEqual({ phone: AFFILIATE_FIELD_TEXT.phone });
    }
    expect(affiliateCreateSchema.parse({ ...base, phone: "  " }).phone).toBeNull();
  });

  it("parses months sent as text the same as a number, and keeps null as no end", () => {
    expect(affiliateCreateSchema.parse({ ...base, shareMonths: "24" }).shareMonths).toBe(24);
    expect(affiliateCreateSchema.parse({ ...base, shareMonths: null }).shareMonths).toBeNull();
    expect(affiliateCreateSchema.parse({ ...base, sharePercent: "12,5" }).sharePercent).toBe(1250);
  });

  it("uses the same rules when editing", () => {
    const r = affiliateUpdateSchema.safeParse({ phone: "98765", sharePercent: "50.01", shareMonths: 61 });
    expect(r.success).toBe(false);
    expect(affiliateFieldErrors(r.success ? [] : r.error.issues)).toEqual({
      phone: AFFILIATE_FIELD_TEXT.phone,
      sharePercent: AFFILIATE_FIELD_TEXT.shareRange,
      shareMonths: AFFILIATE_FIELD_TEXT.months,
    });
    expect(affiliateUpdateSchema.parse({ phone: "09876543210" }).phone).toBe("+919876543210");
  });

  it("maps a route's issues and error codes onto fields", () => {
    expect(affiliateFieldErrors([{ path: ["code"], message: "x" }, { path: ["code"], message: "y" }, { path: [], message: "z" }])).toEqual({ code: "x" });
    expect(affiliateFieldErrors("not issues")).toEqual({});
    expect(AFFILIATE_ERROR_FIELD.affiliate_code_taken).toBe("code");
  });
});

describe("normalisePartnerPhone", () => {
  it("adds the trunk-0 form to what lib/phone.ts already reads", () => {
    for (const p of ["09876543210", "098765 43210", "98765 43210", "+91 98765-43210", "919876543210"]) {
      expect(normalisePartnerPhone(p), p).toBe("+919876543210");
    }
    expect(normalisePartnerPhone("98765")).toBe("98765");
  });

  it("reads an STD landline as its E.164 form, which is why the shared helper doesn't do this", () => {
    // Riders, checkout and store-builder refuse "080 2345 6789" through lib/phone.ts; the partner form takes it.
    expect(normalisePartnerPhone("080 2345 6789")).toBe("+918023456789");
  });
});

describe("payoutBlock (D1, rule 8)", () => {
  it("allows any amount up to payable once payable reaches the minimum", () => {
    expect(AFFILIATE_PAYOUT_MIN_PAISE).toBe(50_000);
    expect(payoutBlock(50_000, 50_000)).toBeNull();
    expect(payoutBlock(1, 50_000)).toBeNull();
    expect(payoutBlock(120_000, 120_000)).toBeNull();
  });

  it("refuses below the minimum, a zero or negative balance, and over payable", () => {
    expect(payoutBlock(49_999, 49_999)).toBe("payout_below_minimum");
    expect(payoutBlock(100, 0)).toBe("payout_below_minimum");
    expect(payoutBlock(100, -129_760)).toBe("payout_below_minimum");
    expect(payoutBlock(50_001, 50_000)).toBe("payout_over_payable");
  });

  it("says how much is payable", () => {
    expect(payoutBelowMinimumText(0)).toBe("Payable balance ₹0.00 is below the ₹500.00 payout minimum.");
    expect(payoutBelowMinimumText(12_000)).toBe("Payable balance ₹120.00 is below the ₹500.00 payout minimum.");
    expect(payoutOverPayableText(123_456_00)).toBe("Amount is more than the payable balance, ₹1,23,456.00.");
    expect(PAYOUT_ERROR_FIELD.payout_over_payable).toBe("grossRupees");
    expect(PAYOUT_ERROR_FIELD.payout_reference_taken).toBe("reference");
  });
});

describe("payout input (D1)", () => {
  const base = { grossRupees: "500", method: "upi", reference: "utr123456", paidOn: "2026-12-05" };
  const issues = (input: Record<string, unknown>) => {
    const r = affiliatePayoutSchema.safeParse({ ...base, ...input });
    return r.success ? [] : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
  };

  it("trims and uppercases the reference, and takes TDS of 0 up to under the amount", () => {
    expect(affiliatePayoutSchema.parse({ ...base, reference: "  utr-77ab  " }).reference).toBe("UTR-77AB");
    expect(affiliatePayoutSchema.parse({ ...base, tdsRupees: "" }).tdsRupees).toBe(0);
    expect(affiliatePayoutSchema.parse({ ...base, tdsRupees: "499.99" }).tdsRupees).toBe(49_999);
  });

  it("refuses amount 0, TDS at or over the amount, negative TDS and a bad reference", () => {
    expect(issues({ grossRupees: "0" })).toEqual(["grossRupees: Amount: an amount in rupees, at most two decimals."]);
    expect(issues({ tdsRupees: "500" })).toEqual([`tdsRupees: ${PAYOUT_FIELD_TEXT.tdsOverAmount}`]);
    expect(issues({ tdsRupees: "600" })).toEqual([`tdsRupees: ${PAYOUT_FIELD_TEXT.tdsOverAmount}`]);
    expect(issues({ tdsRupees: "-1" })).toEqual(["tdsRupees: TDS: an amount in rupees, at most two decimals."]);
    expect(issues({ reference: "   " })).toEqual([`reference: ${PAYOUT_FIELD_TEXT.referenceEmpty}`]);
    expect(issues({ reference: undefined })).toEqual([`reference: ${PAYOUT_FIELD_TEXT.referenceEmpty}`]);
    expect(issues({ reference: "x".repeat(65) })).toEqual([`reference: ${PAYOUT_FIELD_TEXT.referenceLong}`]);
    expect(issues({ reference: ` ${"x".repeat(64)} ` })).toEqual([]);
  });
});

describe("archive (D6, rule 9)", () => {
  const bal = (payablePaise: number, heldPaise: number) => ({ payablePaise, heldPaise });

  it("counts money due when anything is payable or held, never a negative balance", () => {
    expect(partnerHasMoneyDue(bal(0, 0))).toBe(false);
    expect(partnerHasMoneyDue(bal(-20_000, 0))).toBe(false);
    expect(partnerHasMoneyDue(bal(1, 0))).toBe(true);
    // Below the payout minimum is still owed.
    expect(partnerHasMoneyDue(bal(49_999, 0))).toBe(true);
    expect(partnerHasMoneyDue(bal(0, 100))).toBe(true);
    expect(partnerHasMoneyDue(bal(-20_000, 100))).toBe(true);
  });

  it("blocks archiving only while money is due", () => {
    expect(archiveBlock(bal(0, 0))).toBeNull();
    expect(archiveBlock(bal(-1, 0))).toBeNull();
    expect(archiveBlock(bal(100, 0))).toBe("affiliate_has_balance");
    expect(archiveBlock(bal(0, 100))).toBe("affiliate_has_balance");
    expect(AFFILIATE_ERROR_TEXT.affiliate_has_balance).toContain(ARCHIVE_BLOCKED_TEXT);
  });

  it("keeps an archived partner owed money on the main list", () => {
    const at = new Date("2026-12-01T00:00:00Z");
    expect(partnerOnMainList({ archivedAt: null, balance: bal(0, 0) })).toBe(true);
    expect(partnerOnMainList({ archivedAt: at, balance: bal(0, 0) })).toBe(false);
    expect(partnerOnMainList({ archivedAt: at, balance: bal(0, 500) })).toBe(true);
    expect(partnerOnMainList({ archivedAt: at, balance: bal(500, 0) })).toBe(true);
  });
});

describe("the partner's page (rule 10)", () => {
  it("shows a store's billing state without its plan", () => {
    expect(partnerStoreStatus({ kind: "paid", plan: "PRO" })).toBe("paying");
    expect(partnerStoreStatus({ kind: "trial", endsAt: new Date() })).toBe("trial");
    expect(partnerStoreStatus({ kind: "locked", since: new Date() })).toBe("not_paying");
    expect(partnerStoreStatus({ kind: "free" })).toBe("not_paying");
  });

  it("builds a link that lands on a Reel and survives /go/'s own check", () => {
    const link = affiliateLinkTo("priya", "/v/orders_scattered");
    expect(link).toBe("/go/priya?to=/v/orders_scattered");
    const to = new URL(link, "https://awaazdo.store").searchParams.get("to");
    expect(safeAffiliateRedirect(to)).toBe("/v/orders_scattered");
  });

  it("encodes a landing path that isn't plain", () => {
    const link = affiliateLinkTo("priya", "/pricing?x=1&y=2");
    expect(new URL(link, "https://awaazdo.store").searchParams.get("to")).toBe("/pricing?x=1&y=2");
  });

  it("only looks up sign-in link tokens that could be ours", () => {
    expect(plausiblePartnerLinkToken("a".repeat(32))).toBe(true);
    expect(plausiblePartnerLinkToken("Ab_-".repeat(8))).toBe(true);
    expect(plausiblePartnerLinkToken("short")).toBe(false);
    expect(plausiblePartnerLinkToken("a".repeat(257))).toBe(false);
    expect(plausiblePartnerLinkToken(`${"a".repeat(20)}/../x`)).toBe(false);
  });
});
