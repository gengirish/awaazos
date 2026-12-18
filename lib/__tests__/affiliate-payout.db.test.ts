/**
 * Partner payout guard (lib/affiliate.ts rule 8, recordAffiliatePayout) and
 * archive (rule 9, setAffiliateArchived) — DB
 * integration test. Runs only with DROPS_DB_TEST=1 against a THROWAWAY Postgres
 * (never production); see lib/__tests__/drops.db.test.ts for the recipe, or
 * `npm run test:affiliates:db` / `npm run test:drops:db`.
 *
 * The balance is recomputed from real rows (referral terms, subscription
 * charges, payouts) under the partner row lock, so the race cases are real.
 */
import { randomBytes } from "node:crypto";

import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AFFILIATE_HOLD_DAYS, affiliatePayoutSchema, encodeViaCookie, partnerOnMainList } from "@/lib/affiliate";

const ENABLED = process.env.DROPS_DB_TEST === "1";
const DAY_MS = 86_400_000;

describe.skipIf(!ENABLED)("partner payouts — DB integration", () => {
  let prisma: PrismaClient;
  let server: typeof import("@/lib/affiliate-server");
  const vendorIds: string[] = [];
  const affiliateIds: string[] = [];

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    // Belt and braces: this test writes rows. Refuse anything that isn't local.
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("affiliate-payout.db.test refuses to run against a non-local DATABASE_URL");
    }
    process.env.AUTH_SECRET ??= "db-test-auth-secret";
    ({ prisma } = await import("@/lib/prisma"));
    server = await import("@/lib/affiliate-server");
  });

  afterAll(async () => {
    if (!prisma) return;
    if (affiliateIds.length) {
      await prisma.affiliatePayout.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
      await prisma.affiliateReferral.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
      await prisma.affiliate.deleteMany({ where: { id: { in: affiliateIds } } });
    }
    if (vendorIds.length) {
      await prisma.subscriptionEvent.deleteMany({ where: { vendorId: { in: vendorIds } } });
      await prisma.vendor.deleteMany({ where: { id: { in: vendorIds } } });
    }
    await prisma.$disconnect();
  });

  const daysAgo = (n: number) => new Date(Date.now() - n * DAY_MS);
  const tag = () => randomBytes(5).toString("hex");

  async function seedPartner() {
    const t = tag();
    const a = await prisma.affiliate.create({
      data: { code: `pay-test-${t}`, name: `Payout Test ${t}`, shareBps: 2000, shareMonths: null, createdById: "db-test" },
    });
    affiliateIds.push(a.id);
    return a.id;
  }

  /** A store the partner brought, with one `subscription.charged` of `amountPaise` (incl. GST) `ageDays` ago. */
  async function seedPayingStore(affiliateId: string, charges: { amountPaise: number; ageDays: number }[]) {
    const t = tag();
    const v = await prisma.vendor.create({
      data: {
        slug: `pay-test-${t}`,
        name: `Payout Store ${t}`,
        ownerName: "Test Owner",
        email: `pay-${t}@example.test`,
        settings: { create: {} },
      },
    });
    vendorIds.push(v.id);
    await prisma.affiliateReferral.create({ data: { vendorId: v.id, affiliateId, shareBps: 2000, shareMonths: null } });
    for (const [i, c] of charges.entries()) {
      await prisma.subscriptionEvent.create({
        data: {
          vendorId: v.id,
          razorpayEventId: `evt_pay_${t}_${i}`,
          event: "subscription.charged",
          subscriptionId: `sub_pay_${t}`,
          paymentId: `pay_${t}_${i}`,
          amountPaise: c.amountPaise,
          status: "active",
          createdAt: daysAgo(c.ageDays),
        },
      });
    }
  }

  const payout = (grossRupees: string, reference: string, tdsRupees = "") =>
    affiliatePayoutSchema.parse({
      grossRupees,
      tdsRupees,
      method: "imps",
      reference,
      paidOn: new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10),
    });

  async function payable(affiliateId: string) {
    const report = await server.loadAffiliateReport();
    return report.find((p) => p.id === affiliateId)!.balance.payablePaise;
  }

  /** The AffiliateError a call throws, as `{ code, status, details }`. */
  async function refusal(p: Promise<unknown>) {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(server.AffiliateError);
    const { code, status, details } = err as InstanceType<typeof server.AffiliateError>;
    return { code, status, details };
  }

  it("refuses any payout while payable is ₹0", async () => {
    const id = await seedPartner();
    expect(await payable(id)).toBe(0);
    expect(await refusal(server.recordAffiliatePayout(id, payout("500", "UTR-ZERO-1"), "admin"))).toEqual({
      code: "payout_below_minimum",
      status: 409,
      details: { payablePaise: 0 },
    });
    expect(await prisma.affiliatePayout.count({ where: { affiliateId: id } })).toBe(0);
  });

  it("refuses while the only earnings are still in the hold", async () => {
    const id = await seedPartner();
    // ₹5,900 incl. GST → ₹5,000 base → 20% = ₹1,000, but only 5 days old.
    await seedPayingStore(id, [{ amountPaise: 590_000, ageDays: 5 }]);
    expect(await payable(id)).toBe(0);
    expect((await refusal(server.recordAffiliatePayout(id, payout("500", "UTR-HELD-1"), "admin"))).code).toBe(
      "payout_below_minimum",
    );
  });

  it("refuses over payable, a reused reference, and pays exactly down to the minimum and then nothing", async () => {
    const id = await seedPartner();
    await seedPayingStore(id, [
      { amountPaise: 590_000, ageDays: AFFILIATE_HOLD_DAYS + 10 }, // ₹1,000 payable
      { amountPaise: 590_000, ageDays: 3 }, // ₹1,000 still held
    ]);
    expect(await payable(id)).toBe(100_000);

    expect(await refusal(server.recordAffiliatePayout(id, payout("1000.01", "UTR-OVER-1"), "admin"))).toEqual({
      code: "payout_over_payable",
      status: 409,
      details: { payablePaise: 100_000 },
    });

    // ₹500 off ₹1,000 leaves exactly the ₹500 minimum.
    await server.recordAffiliatePayout(id, payout("500", "utr-first-1", "10"), "admin");
    const first = await prisma.affiliatePayout.findFirstOrThrow({ where: { affiliateId: id } });
    expect(first).toMatchObject({ reference: "UTR-FIRST-1", grossPaise: 50_000, tdsPaise: 1_000, netPaise: 49_000 });
    expect(await payable(id)).toBe(50_000);

    // Same transfer again, in any case: refused before the balance is looked at.
    expect((await refusal(server.recordAffiliatePayout(id, payout("100", "UTR-first-1"), "admin"))).code).toBe(
      "payout_reference_taken",
    );

    // Exactly at the threshold: allowed.
    await server.recordAffiliatePayout(id, payout("500", "UTR-SECOND-1"), "admin");
    expect(await payable(id)).toBe(0);

    expect(await refusal(server.recordAffiliatePayout(id, payout("1", "UTR-THIRD-1"), "admin"))).toEqual({
      code: "payout_below_minimum",
      status: 409,
      details: { payablePaise: 0 },
    });
    expect(await prisma.affiliatePayout.count({ where: { affiliateId: id } })).toBe(2);
  });

  it("refuses TDS at or over the amount before anything is written", () => {
    expect(affiliatePayoutSchema.safeParse({ ...payout("500", "UTR-TDS-1"), grossRupees: "500", tdsRupees: "500" }).success).toBe(false);
    expect(affiliatePayoutSchema.safeParse({ ...payout("500", "UTR-TDS-1"), grossRupees: "500", tdsRupees: "600" }).success).toBe(false);
  });

  it("serialises two payouts racing for the same balance: one wins", async () => {
    const id = await seedPartner();
    await seedPayingStore(id, [{ amountPaise: 590_000, ageDays: AFFILIATE_HOLD_DAYS + 1 }]); // ₹1,000
    const results = await Promise.allSettled([
      server.recordAffiliatePayout(id, payout("600", "UTR-RACE-A"), "admin"),
      server.recordAffiliatePayout(id, payout("600", "UTR-RACE-B"), "admin"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    // The loser waited on the lock and saw the winner's ₹600: ₹400 left is under the minimum.
    expect(lost.reason).toMatchObject({ code: "payout_below_minimum", details: { payablePaise: 40_000 } });
    expect(await payable(id)).toBe(40_000);
  });

  it("records a double-submitted transfer once", async () => {
    const id = await seedPartner();
    await seedPayingStore(id, [{ amountPaise: 590_000, ageDays: AFFILIATE_HOLD_DAYS + 1 }]);
    const results = await Promise.allSettled([
      server.recordAffiliatePayout(id, payout("500", "UTR-DOUBLE-1"), "admin"),
      server.recordAffiliatePayout(id, payout("500", "utr-double-1"), "admin"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({
      code: "payout_reference_taken",
    });
    expect(await prisma.affiliatePayout.count({ where: { affiliateId: id } })).toBe(1);
  });

  it("answers 404 for an unknown partner without writing", async () => {
    expect((await refusal(server.recordAffiliatePayout("no-such-partner", payout("500", "UTR-NONE-1"), "admin"))).code).toBe(
      "not_found",
    );
  });

  // ─── Archive (rule 9, D6) ───────────────────────────────────────────

  const archivedAt = async (id: string) =>
    (await prisma.affiliate.findUniqueOrThrow({ where: { id }, select: { archivedAt: true } })).archivedAt;
  const listedOnMain = async (id: string) =>
    partnerOnMainList((await server.loadAffiliateReport()).find((p) => p.id === id)!);

  it("archives a partner with nothing due, keeps the first date, and restores", async () => {
    const id = await seedPartner();
    const first = new Date("2026-12-01T10:00:00Z");
    await server.setAffiliateArchived(id, true, first);
    await server.setAffiliateArchived(id, true, new Date("2026-12-05T10:00:00Z"));
    expect(await archivedAt(id)).toEqual(first);
    expect(await listedOnMain(id)).toBe(false);

    await server.setAffiliateArchived(id, false);
    expect(await archivedAt(id)).toBeNull();
    expect(await listedOnMain(id)).toBe(true);
    expect(await prisma.affiliate.count({ where: { id } })).toBe(1);
  });

  it("refuses to archive while earnings are in the hold", async () => {
    const id = await seedPartner();
    await seedPayingStore(id, [{ amountPaise: 590_000, ageDays: 5 }]);
    expect(await refusal(server.setAffiliateArchived(id, true))).toEqual({
      code: "affiliate_has_balance",
      status: 409,
      details: { payablePaise: 0, heldPaise: 100_000 },
    });
    expect(await archivedAt(id)).toBeNull();
  });

  it("refuses to archive while payable, and allows it once paid out", async () => {
    const id = await seedPartner();
    await seedPayingStore(id, [{ amountPaise: 590_000, ageDays: AFFILIATE_HOLD_DAYS + 1 }]);
    expect((await refusal(server.setAffiliateArchived(id, true))).details).toEqual({ payablePaise: 100_000, heldPaise: 0 });
    await server.recordAffiliatePayout(id, payout("1000", "UTR-ARCHIVE-1"), "admin");
    await server.setAffiliateArchived(id, true);
    expect(await archivedAt(id)).not.toBeNull();
    // Stores and payouts are kept.
    expect(await prisma.affiliateReferral.count({ where: { affiliateId: id } })).toBe(1);
    expect(await prisma.affiliatePayout.count({ where: { affiliateId: id } })).toBe(1);
  });

  it("comes back to the main list when an archived partner is owed money again", async () => {
    const id = await seedPartner();
    await server.setAffiliateArchived(id, true);
    expect(await listedOnMain(id)).toBe(false);
    await seedPayingStore(id, [{ amountPaise: 590_000, ageDays: 2 }]);
    expect(await listedOnMain(id)).toBe(true);
    expect(await archivedAt(id)).not.toBeNull();
  });

  it("an archived partner's link attributes no sign-ups until restored", async () => {
    const id = await seedPartner();
    const { code } = await prisma.affiliate.findUniqueOrThrow({ where: { id }, select: { code: true } });
    const now = Date.now();
    const cookie = encodeViaCookie(code, now);
    const signUp = { email: `new-${tag()}@example.test`, phone: null };
    expect(await server.resolvePartnerForSignUp(cookie, signUp, prisma, now)).toMatchObject({ id });

    await server.setAffiliateArchived(id, true);
    expect(await server.resolvePartnerForSignUp(cookie, signUp, prisma, now)).toBeNull();

    await server.setAffiliateArchived(id, false);
    expect(await server.resolvePartnerForSignUp(cookie, signUp, prisma, now)).toMatchObject({ id });
  });

  it("answers 404 when archiving or restoring an unknown partner", async () => {
    expect((await refusal(server.setAffiliateArchived("no-such-partner", true))).code).toBe("not_found");
    expect((await refusal(server.setAffiliateArchived("no-such-partner", false))).code).toBe("not_found");
  });
});
