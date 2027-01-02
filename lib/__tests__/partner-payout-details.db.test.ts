/**
 * A partner's payout details (lib/partner-payout-details.ts): saved encrypted with
 * only masks in plain, a replaced account marked as changed, a reveal recorded
 * before the values come back, and the pay-to account deleted on archive while the
 * PAN stays. DB integration test. Runs only with DROPS_DB_TEST=1 against a
 * THROWAWAY Postgres (never production): `npm run test:affiliates:db`.
 */
import { randomBytes } from "node:crypto";

import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ENABLED = process.env.DROPS_DB_TEST === "1";

describe.skipIf(!ENABLED)("partner payout details — DB integration", () => {
  let prisma: PrismaClient;
  let details: typeof import("@/lib/partner-payout-details-server");
  let affiliates: typeof import("@/lib/affiliate-server");
  let pure: typeof import("@/lib/partner-payout-details");
  let box: typeof import("@/lib/secret-box");
  const affiliateIds: string[] = [];
  const userIds: string[] = [];
  const KEY = randomBytes(32).toString("base64");

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("partner-payout-details.db.test refuses to run against a non-local DATABASE_URL");
    }
    process.env.AUTH_SECRET ??= "db-test-auth-secret";
    // lib/env.ts parses once at import, so the key goes in before it loads.
    process.env.PARTNER_DETAILS_ENCRYPTION_KEY = KEY;
    ({ prisma } = await import("@/lib/prisma"));
    details = await import("@/lib/partner-payout-details-server");
    affiliates = await import("@/lib/affiliate-server");
    pure = await import("@/lib/partner-payout-details");
    box = await import("@/lib/secret-box");
  });

  afterAll(async () => {
    if (!prisma) return;
    if (affiliateIds.length) {
      await prisma.affiliatePayoutDetailsReveal.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
      await prisma.affiliatePayoutDetails.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
      await prisma.affiliate.deleteMany({ where: { id: { in: affiliateIds } } });
    }
    if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  async function seedPartner() {
    const t = randomBytes(5).toString("hex");
    const u = await prisma.user.create({ data: { email: `payout-${t}@example.test` } });
    userIds.push(u.id);
    const a = await prisma.affiliate.create({
      data: { code: `payout-${t}`, name: `Payout Partner ${t}`, shareBps: 1000, createdById: "admin-test", userId: u.id },
    });
    affiliateIds.push(a.id);
    return { affiliateId: a.id, userId: u.id, email: u.email };
  }

  const UPI = { method: "upi" as const, upiId: "ravi.k@okhdfc" };
  const BANK = {
    method: "bank" as const,
    holderName: "Ravi Kumar",
    accountNumber: "123456789012",
    accountNumberConfirm: "123456789012",
    ifsc: "HDFC0001234",
  };
  const TAX = { pan: "ABCDE1234F", panName: "Ravi Kumar", gstin: "" };

  it("stores the account and PAN encrypted, with only masks in plain, and answers the sign-in address", async () => {
    const { affiliateId, userId, email } = await seedPartner();
    const saved = await details.savePartnerPayoutDetails(userId, { payTo: UPI, tax: TAX });
    expect(saved.notify.to).toBe(email);
    expect(saved.view.payTo).toEqual({ method: "upi", masked: "r•••@okhdfc" });
    expect(saved.view.tax).toEqual({ panMasked: "••••••234F", panName: "Ravi Kumar", gstin: null });

    const row = await prisma.affiliatePayoutDetails.findUniqueOrThrow({ where: { affiliateId } });
    const plainColumns = JSON.stringify({ ...row, accountEnc: undefined, panEnc: undefined });
    expect(plainColumns).not.toContain("ravi.k@okhdfc");
    expect(plainColumns).not.toContain("ABCDE1234F");
    expect(row.accountEnc).not.toContain("ravi");
    expect(row.panEnc).not.toContain("ABCDE");
    // The first account is not a change.
    expect(row.accountChangedAt).toBeNull();
  });

  it("marks a replaced account as changed, but not a first account or a tax-only save", async () => {
    const { affiliateId, userId } = await seedPartner();
    await details.savePartnerPayoutDetails(userId, { tax: TAX });
    await details.savePartnerPayoutDetails(userId, { payTo: UPI });
    let row = await prisma.affiliatePayoutDetails.findUniqueOrThrow({ where: { affiliateId } });
    expect(row.accountChangedAt).toBeNull();

    const at = new Date("2027-01-05T06:00:00Z");
    await details.savePartnerPayoutDetails(userId, { payTo: BANK }, at);
    row = await prisma.affiliatePayoutDetails.findUniqueOrThrow({ where: { affiliateId } });
    expect(row.accountChangedAt?.toISOString()).toBe(at.toISOString());
    expect(row).toMatchObject({ method: "bank", accountMasked: "••••9012", ifsc: "HDFC0001234", holderName: "Ravi Kumar" });
    // The tax part is untouched by a pay-to save.
    expect(row.panLast4).toBe("234F");
  });

  it("reveals the full values to an admin, recording who and when first", async () => {
    const { affiliateId, userId } = await seedPartner();
    await details.savePartnerPayoutDetails(userId, { payTo: BANK, tax: { ...TAX, gstin: "29ABCDE1234F1Z5" } });
    const out = await details.revealPartnerPayoutDetails(affiliateId, "admin-1");
    expect(out.payTo).toEqual({ method: "bank", accountNumber: "123456789012", holderName: "Ravi Kumar", ifsc: "HDFC0001234" });
    expect(out.tax).toEqual({ pan: "ABCDE1234F", panName: "Ravi Kumar", gstin: "29ABCDE1234F1Z5" });
    const reveals = await prisma.affiliatePayoutDetailsReveal.findMany({ where: { affiliateId } });
    expect(reveals.map((r) => r.revealedById)).toEqual(["admin-1"]);
  });

  it("refuses to reveal when nothing is entered, and records nothing", async () => {
    const { affiliateId } = await seedPartner();
    await expect(details.revealPartnerPayoutDetails(affiliateId, "admin-1")).rejects.toMatchObject({
      code: "no_payout_details",
      status: 404,
    });
    expect(await prisma.affiliatePayoutDetailsReveal.count({ where: { affiliateId } })).toBe(0);
  });

  it("a box copied onto another partner's row won't open", async () => {
    const a = await seedPartner();
    const b = await seedPartner();
    await details.savePartnerPayoutDetails(a.userId, { payTo: UPI });
    await details.savePartnerPayoutDetails(b.userId, { payTo: { method: "upi", upiId: "other@okaxis" } });
    const rowA = await prisma.affiliatePayoutDetails.findUniqueOrThrow({ where: { affiliateId: a.affiliateId } });
    await prisma.affiliatePayoutDetails.update({ where: { affiliateId: b.affiliateId }, data: { accountEnc: rowA.accountEnc } });
    await expect(details.revealPartnerPayoutDetails(b.affiliateId, "admin-1")).rejects.toBeInstanceOf(box.SecretBoxDecryptError);
    // And the right AAD still opens A's.
    const key = box.parseSecretBoxKey(KEY);
    expect(box.decryptWithKey(rowA.accountEnc!, key, pure.payoutDetailsAad(a.affiliateId, "account"))).toBe("ravi.k@okhdfc");
  });

  it("refuses an account with no partner", async () => {
    const t = randomBytes(5).toString("hex");
    const u = await prisma.user.create({ data: { email: `nopartner-${t}@example.test` } });
    userIds.push(u.id);
    await expect(details.savePartnerPayoutDetails(u.id, { payTo: UPI })).rejects.toMatchObject({ code: "not_found", status: 404 });
  });

  it("archiving deletes the pay-to account and keeps the PAN; a new account after that counts as a change", async () => {
    const { affiliateId, userId } = await seedPartner();
    await details.savePartnerPayoutDetails(userId, { payTo: UPI, tax: TAX });
    const at = new Date("2027-01-06T06:00:00Z");
    await affiliates.setAffiliateArchived(affiliateId, true, at);
    let row = await prisma.affiliatePayoutDetails.findUniqueOrThrow({ where: { affiliateId } });
    expect(row).toMatchObject({ method: null, accountEnc: null, accountMasked: null, panLast4: "234F", panName: "Ravi Kumar" });
    expect(row.panEnc).not.toBeNull();
    expect(row.accountRemovedAt?.toISOString()).toBe(at.toISOString());

    await details.savePartnerPayoutDetails(userId, { payTo: UPI }, new Date("2027-01-07T06:00:00Z"));
    row = await prisma.affiliatePayoutDetails.findUniqueOrThrow({ where: { affiliateId } });
    expect(row.accountRemovedAt).toBeNull();
    expect(row.accountChangedAt).not.toBeNull();
  });

  it("the admin report and the partner's page carry masks only", async () => {
    const { affiliateId, userId } = await seedPartner();
    await details.savePartnerPayoutDetails(userId, { payTo: UPI, tax: TAX });
    const report = (await affiliates.loadAffiliateReport()).find((p) => p.id === affiliateId)!;
    const dash = (await affiliates.loadPartnerDashboard(userId))!;
    for (const blob of [JSON.stringify(report.payoutDetails), JSON.stringify(dash.payoutDetails)]) {
      expect(blob).toContain("r•••@okhdfc");
      expect(blob).not.toContain("ravi.k@okhdfc");
      expect(blob).not.toContain("ABCDE1234F");
      expect(blob).not.toContain("v1:");
    }
  });
});
