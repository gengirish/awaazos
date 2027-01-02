import { describe, expect, it } from "vitest";

import {
  indianFinancialYear,
  maskAccountNumber,
  maskUpiId,
  paidThisFinancialYear,
  payToLine,
  payToSchema,
  payoutDetailsAad,
  payoutDetailsBodySchema,
  payoutDetailsChangedLines,
  payoutDetailsView,
  payoutMethodFor,
  recentlyChanged,
  taxSchema,
} from "@/lib/partner-payout-details";

const DAY = 24 * 60 * 60 * 1000;

describe("payToSchema", () => {
  it("accepts a UPI ID and trims it", () => {
    expect(payToSchema.parse({ method: "upi", upiId: "  ravi.k@okhdfc " })).toEqual({ method: "upi", upiId: "ravi.k@okhdfc" });
  });

  it("refuses a UPI ID without a provider", () => {
    expect(payToSchema.safeParse({ method: "upi", upiId: "ravi" }).success).toBe(false);
  });

  it("accepts a bank account, compacting spaces and uppercasing the IFSC", () => {
    const v = payToSchema.parse({
      method: "bank",
      holderName: "Ravi Kumar",
      accountNumber: "1234 5678 9012",
      accountNumberConfirm: "123456789012",
      ifsc: "hdfc0001234",
    });
    expect(v).toMatchObject({ accountNumber: "123456789012", ifsc: "HDFC0001234" });
  });

  it("refuses two account numbers that differ, on the confirm field", () => {
    const r = payToSchema.safeParse({
      method: "bank",
      holderName: "Ravi Kumar",
      accountNumber: "123456789012",
      accountNumberConfirm: "123456789013",
      ifsc: "HDFC0001234",
    });
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.path.join("."))).toEqual(["accountNumberConfirm"]);
  });

  it("refuses a short account number and a bad IFSC (fifth character must be 0)", () => {
    const r = payToSchema.safeParse({
      method: "bank",
      holderName: "Ravi Kumar",
      accountNumber: "12345",
      accountNumberConfirm: "12345",
      ifsc: "HDFC1001234",
    });
    expect(r.error!.issues.map((i) => i.path[0]).sort()).toEqual(["accountNumber", "ifsc"]);
  });

  it("refuses fields of the other method", () => {
    expect(payToSchema.safeParse({ method: "upi", upiId: "ravi@okaxis", accountNumber: "123456789" }).success).toBe(false);
  });
});

describe("taxSchema", () => {
  it("accepts a PAN in any case, with an empty GSTIN", () => {
    expect(taxSchema.parse({ pan: "abcde1234f", panName: "Ravi Kumar", gstin: "" })).toEqual({
      pan: "ABCDE1234F",
      panName: "Ravi Kumar",
      gstin: "",
    });
  });

  it("refuses a malformed PAN", () => {
    expect(taxSchema.safeParse({ pan: "ABCD12345F", panName: "Ravi Kumar" }).success).toBe(false);
  });

  it("accepts a GSTIN carrying the same PAN, refuses one for another PAN", () => {
    expect(taxSchema.safeParse({ pan: "ABCDE1234F", panName: "Ravi", gstin: "29ABCDE1234F1Z5" }).success).toBe(true);
    const r = taxSchema.safeParse({ pan: "ABCDE1234F", panName: "Ravi", gstin: "29ZZZZZ9999Z1Z5" });
    expect(r.error!.issues[0]!.path).toEqual(["gstin"]);
  });
});

describe("payoutDetailsBodySchema", () => {
  it("needs at least one part, and no other keys", () => {
    expect(payoutDetailsBodySchema.safeParse({}).success).toBe(false);
    expect(payoutDetailsBodySchema.safeParse({ tax: { pan: "ABCDE1234F", panName: "Ravi" }, extra: 1 }).success).toBe(false);
    expect(payoutDetailsBodySchema.safeParse({ payTo: { method: "upi", upiId: "ravi@okaxis" } }).success).toBe(true);
  });
});

describe("masks", () => {
  it("shows the UPI ID's first character and provider only", () => {
    expect(maskUpiId("ravi.k@okhdfc")).toBe("r•••@okhdfc");
  });

  it("shows an account's last four only", () => {
    expect(maskAccountNumber("123456789012")).toBe("••••9012");
  });

  it("builds a view from the plain columns and never needs the encrypted ones", () => {
    const view = payoutDetailsView({
      method: "bank",
      accountMasked: "••••9012",
      holderName: "Ravi Kumar",
      ifsc: "HDFC0001234",
      accountChangedAt: null,
      accountRemovedAt: null,
      panLast4: "234F",
      panName: "Ravi Kumar",
      gstin: null,
      updatedAt: new Date(0),
    });
    expect(view!.payTo).toEqual({ method: "bank", masked: "••••9012", holderName: "Ravi Kumar", ifsc: "HDFC0001234" });
    expect(view!.tax).toEqual({ panMasked: "••••••234F", panName: "Ravi Kumar", gstin: null });
    expect(payToLine(view!.payTo!)).toBe("Bank account ••••9012 (HDFC0001234)");
    expect(payoutMethodFor(view!.payTo)).toBe("imps");
    expect(payoutMethodFor(null)).toBe("upi");
  });

  it("binds AAD to the partner and the field", () => {
    expect(payoutDetailsAad("a1", "account")).not.toBe(payoutDetailsAad("a2", "account"));
    expect(payoutDetailsAad("a1", "account")).not.toBe(payoutDetailsAad("a1", "pan"));
  });
});

describe("recentlyChanged", () => {
  const now = new Date("2027-01-10T06:00:00Z");
  it("warns for 7 days after a change, not after", () => {
    expect(recentlyChanged(null, now)).toBe(false);
    expect(recentlyChanged(new Date(now.getTime() - 6 * DAY), now)).toBe(true);
    expect(recentlyChanged(new Date(now.getTime() - 7 * DAY), now)).toBe(false);
  });
});

describe("indianFinancialYear", () => {
  it("starts at 1 April 00:00 IST", () => {
    const fy = indianFinancialYear(new Date("2027-01-02T00:00:00Z"));
    expect(fy.label).toBe("2026–27");
    expect(fy.start.toISOString()).toBe("2026-03-31T18:30:00.000Z");
    expect(fy.end.toISOString()).toBe("2027-03-31T18:30:00.000Z");
  });

  it("moves on at IST midnight, not UTC", () => {
    expect(indianFinancialYear(new Date("2027-03-31T18:29:59Z")).label).toBe("2026–27");
    expect(indianFinancialYear(new Date("2027-03-31T18:30:00Z")).label).toBe("2027–28");
  });

  it("sums only this year's gross", () => {
    const now = new Date("2027-01-02T00:00:00Z");
    const total = paidThisFinancialYear(
      [
        { grossPaise: 100_000, paidAt: new Date("2026-03-31T18:29:00Z") },
        { grossPaise: 250_000, paidAt: new Date("2026-04-01T06:30:00Z") },
        { grossPaise: 70_000, paidAt: new Date("2026-12-01T06:30:00Z") },
      ],
      now,
    );
    expect(total).toBe(320_000);
  });
});

describe("payoutDetailsChangedLines", () => {
  it("carries masks only", () => {
    const lines = payoutDetailsChangedLines({
      payTo: { method: "upi", masked: "r•••@okhdfc" },
      tax: { panMasked: "••••••234F", panName: "Ravi Kumar", gstin: null },
      supportEmail: "help@example.com",
    });
    const all = [lines.subject, lines.intro, ...lines.facts, lines.notYou].join("\n");
    expect(all).toContain("UPI r•••@okhdfc");
    expect(all).toContain("PAN: ••••••234F");
    expect(all).not.toMatch(/ABCDE1234F|ravi\.k@okhdfc/);
    expect(lines.notYou).toContain("help@example.com");
  });
});
