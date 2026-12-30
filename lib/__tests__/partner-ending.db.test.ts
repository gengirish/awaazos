/**
 * Ending a partner's arrangement (lib/partner-ending.ts): final, one per partner,
 * stops the link for good, snapshots the balance as the pages compute it, and
 * emails the final statement. DB integration test. Runs only with DROPS_DB_TEST=1
 * against a THROWAWAY Postgres (never production): `npm run test:affiliates:db`.
 */
import { randomBytes } from "node:crypto";

import type { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { encodeViaCookie } from "@/lib/affiliate";
import { partnerEndSchema, type PartnerEndedBy } from "@/lib/partner-ending";
import { PARTNER_TERMS_VERSION } from "@/lib/partner-terms";

const ENABLED = process.env.DROPS_DB_TEST === "1";
const DAY_MS = 86_400_000;

describe.skipIf(!ENABLED)("partner ending — DB integration", () => {
  let prisma: PrismaClient;
  let ending: typeof import("@/lib/partner-ending-server");
  let server: typeof import("@/lib/affiliate-server");
  const vendorIds: string[] = [];
  const affiliateIds: string[] = [];
  const userIds: string[] = [];

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("partner-ending.db.test refuses to run against a non-local DATABASE_URL");
    }
    process.env.AUTH_SECRET ??= "db-test-auth-secret";
    ({ prisma } = await import("@/lib/prisma"));
    ending = await import("@/lib/partner-ending-server");
    server = await import("@/lib/affiliate-server");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    if (!prisma) return;
    if (affiliateIds.length) {
      await prisma.affiliateEnding.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
      await prisma.affiliateTermsAcceptance.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
      await prisma.affiliatePayout.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
      await prisma.affiliateReferral.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
      await prisma.affiliate.deleteMany({ where: { id: { in: affiliateIds } } });
    }
    if (vendorIds.length) {
      await prisma.subscriptionEvent.deleteMany({ where: { vendorId: { in: vendorIds } } });
      await prisma.vendor.deleteMany({ where: { id: { in: vendorIds } } });
    }
    if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  const tag = () => randomBytes(5).toString("hex");
  const daysAgo = (n: number) => new Date(Date.now() - n * DAY_MS);

  /** A partner at 20%, optionally with a linked /partner account and their own email. */
  async function seedPartner(opts: { linked?: boolean; email?: string | null } = {}) {
    const t = tag();
    let userId: string | null = null;
    let userEmail: string | null = null;
    if (opts.linked) {
      const u = await prisma.user.create({ data: { email: `end-${t}@example.test` } });
      userIds.push(u.id);
      userId = u.id;
      userEmail = u.email;
    }
    const a = await prisma.affiliate.create({
      data: {
        code: `end-${t}`,
        name: `End Partner ${t}`,
        email: opts.email ?? null,
        shareBps: 2000,
        shareMonths: null,
        createdById: "db-test",
        userId,
        userLinkedAt: userId ? new Date() : null,
      },
    });
    affiliateIds.push(a.id);
    return { partner: a, userId, userEmail };
  }

  /** A store the partner brought, with `subscription.charged` rows (amounts incl. 18% GST). */
  async function seedPayingStore(affiliateId: string, charges: { amountPaise: number; ageDays: number }[]) {
    const t = tag();
    const v = await prisma.vendor.create({
      data: { slug: `end-test-${t}`, name: `End Store ${t}`, ownerName: "Owner", email: `end-store-${t}@example.test`, settings: { create: {} } },
    });
    vendorIds.push(v.id);
    await prisma.affiliateReferral.create({ data: { vendorId: v.id, affiliateId, shareBps: 2000, shareMonths: null } });
    for (const [i, c] of charges.entries()) {
      await prisma.subscriptionEvent.create({
        data: {
          vendorId: v.id,
          razorpayEventId: `evt_end_${t}_${i}`,
          event: "subscription.charged",
          subscriptionId: `sub_end_${t}`,
          paymentId: `pay_end_${t}_${i}`,
          amountPaise: c.amountPaise,
          status: "active",
          createdAt: daysAgo(c.ageDays),
        },
      });
    }
    return v;
  }

  const input = (code: string, endedBy: PartnerEndedBy = "partner_asked", reason?: string) =>
    partnerEndSchema.parse({ endedBy, reason, confirmCode: code });

  function stubMail() {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ message_id: "m1" }), { status: 200 }));
    vi.stubEnv("AGENTMAIL_API_KEY", "test-key");
    vi.stubEnv("AGENTMAIL_INBOX_ID", "inbox@example.test");
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("records the ending with the balance the page shows, and stops the link", async () => {
    const { partner } = await seedPartner();
    // ₹5,900 incl. GST → ₹5,000 → 20% = ₹1,000 per charge: one past the hold, one in it.
    await seedPayingStore(partner.id, [
      { amountPaise: 590_000, ageDays: 45 },
      { amountPaise: 590_000, ageDays: 5 },
    ]);
    await seedPayingStore(partner.id, []);
    const before = (await server.loadAffiliateReport()).find((p) => p.id === partner.id)!;

    const at = new Date();
    const { endedAt } = await ending.endPartnership(partner.id, input(partner.code), "admin-1", at);
    expect(endedAt).toEqual(at);

    const row = await prisma.affiliateEnding.findUniqueOrThrow({ where: { affiliateId: partner.id } });
    expect(row).toMatchObject({
      endedBy: "partner_asked",
      reason: null,
      recordedById: "admin-1",
      earnedPaise: before.balance.earnedPaise,
      heldPaise: before.balance.heldPaise,
      paidPaise: 0,
      payablePaise: before.balance.payablePaise,
      storeCount: 2,
      payingStores: 1,
      emailedAt: null,
    });
    expect(row.earnedPaise).toBe(200_000);
    expect(row.heldPaise).toBe(100_000);

    const after = await prisma.affiliate.findUniqueOrThrow({ where: { id: partner.id } });
    expect(after.stoppedAt).toEqual(at);
    const report = (await server.loadAffiliateReport()).find((p) => p.id === partner.id)!;
    expect(report.ending).toMatchObject({ endedBy: "partner_asked", reason: null, emailedAt: null });
  });

  it("is final: a second ending is 409, and the Stop switch can't resume the link", async () => {
    const { partner } = await seedPartner();
    await ending.endPartnership(partner.id, input(partner.code), "admin-1");
    await expect(ending.endPartnership(partner.id, input(partner.code, "our_decision"), "admin-2")).rejects.toMatchObject({
      code: "affiliate_already_ended",
      status: 409,
    });
    await expect(server.updateAffiliate(partner.id, { stopped: false })).rejects.toMatchObject({ code: "affiliate_ended", status: 409 });
    // Other edits still work (a name spelling, an email for the statement).
    await expect(server.updateAffiliate(partner.id, { name: "Asha Rao" })).resolves.toMatchObject({ id: partner.id });
    expect(await prisma.affiliateEnding.count({ where: { affiliateId: partner.id } })).toBe(1);
  });

  it("two admins ending at once: one wins, the other gets 409", async () => {
    const { partner } = await seedPartner();
    const results = await Promise.allSettled([
      ending.endPartnership(partner.id, input(partner.code), "admin-1"),
      ending.endPartnership(partner.id, input(partner.code, "our_decision"), "admin-2"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: "affiliate_already_ended", status: 409 });
  });

  it("refuses the wrong code (400) and an unknown partner (404); nothing is written", async () => {
    const { partner } = await seedPartner();
    await expect(ending.endPartnership(partner.id, input("someone-else"), "admin-1")).rejects.toMatchObject({
      code: "confirm_code_mismatch",
      status: 400,
    });
    expect(await prisma.affiliateEnding.count({ where: { affiliateId: partner.id } })).toBe(0);
    expect((await prisma.affiliate.findUniqueOrThrow({ where: { id: partner.id } })).stoppedAt).toBeNull();
    await expect(ending.endPartnership("no-such-partner", input("x"), "admin-1")).rejects.toMatchObject({ status: 404 });
  });

  it("keeps an earlier stop date; a reason is stored only for a conduct ending", async () => {
    const stoppedAt = new Date("2026-12-01T00:00:00Z");
    const a = await seedPartner();
    await prisma.affiliate.update({ where: { id: a.partner.id }, data: { stoppedAt } });
    await ending.endPartnership(a.partner.id, { ...input(a.partner.code), reason: "should be dropped" }, "admin-1");
    expect((await prisma.affiliate.findUniqueOrThrow({ where: { id: a.partner.id } })).stoppedAt).toEqual(stoppedAt);
    expect((await prisma.affiliateEnding.findUniqueOrThrow({ where: { affiliateId: a.partner.id } })).reason).toBeNull();

    const b = await seedPartner();
    await ending.endPartnership(b.partner.id, input(b.partner.code, "conduct", "Posted the link in groups they had not joined."), "admin-1");
    expect((await prisma.affiliateEnding.findUniqueOrThrow({ where: { affiliateId: b.partner.id } })).reason).toBe(
      "Posted the link in groups they had not joined.",
    );
  });

  it("an ended partner's link attributes no new sign-up, and their account can't accept new terms", async () => {
    const { partner, userId } = await seedPartner({ linked: true });
    await ending.endPartnership(partner.id, input(partner.code), "admin-1");
    // Even if someone clears the stop date by hand, the ending still blocks attribution.
    await prisma.affiliate.update({ where: { id: partner.id }, data: { stoppedAt: null } });
    const cookie = encodeViaCookie(partner.code, Date.now());
    expect(await server.resolvePartnerForSignUp(cookie, { email: "new@example.test", phone: null })).toBeNull();

    const terms = await import("@/lib/partner-terms-server");
    await expect(terms.acceptPartnerTerms(userId!, PARTNER_TERMS_VERSION)).rejects.toMatchObject({ code: "affiliate_ended", status: 409 });
  });

  it("emails the final statement to the linked account, with the recorded figures, and marks it sent", async () => {
    const { partner, userId, userEmail } = await seedPartner({ linked: true, email: "own@example.test" });
    const store = await seedPayingStore(partner.id, [{ amountPaise: 590_000, ageDays: 45 }]);
    await ending.endPartnership(partner.id, input(partner.code), "admin-1");
    // A charge after the ending changes the live balance, not the recorded statement.
    await prisma.subscriptionEvent.create({
      data: {
        vendorId: store.id,
        razorpayEventId: `evt_after_${tag()}`,
        event: "subscription.charged",
        subscriptionId: "sub_after",
        paymentId: `pay_after_${tag()}`,
        amountPaise: 590_000,
        status: "active",
        createdAt: new Date(),
      },
    });

    const fetchMock = stubMail();
    const sentAt = new Date("2026-12-30T08:00:00Z");
    await expect(ending.emailPartnerFinalStatement(partner.id, sentAt)).resolves.toEqual({ delivered: true, noAddress: false });
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string);
    expect(body.to).toEqual([userEmail]);
    expect(body.text).toContain(`Partner code: ${partner.code}`);
    expect(body.text).toContain("Earned so far: ₹1,000.00");
    expect(body.text).toContain(store.name);
    expect(body.text).toContain("/partner/statement");

    expect((await prisma.affiliateEnding.findUniqueOrThrow({ where: { affiliateId: partner.id } })).emailedAt).toEqual(sentAt);
    // The partner still sees the page, with the ending on it.
    const dash = (await server.loadPartnerDashboard(userId!))!;
    expect(dash.ending).toMatchObject({ endedBy: "partner_asked" });
    expect(dash.linkPaused).toBe(true);
  });

  it("falls back to the partner's own email; with neither, says so; a failed send leaves emailedAt empty", async () => {
    const own = await seedPartner({ email: "own-only@example.test" });
    await ending.endPartnership(own.partner.id, input(own.partner.code), "admin-1");
    const fetchMock = stubMail();
    await ending.emailPartnerFinalStatement(own.partner.id);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body as string).to).toEqual(["own-only@example.test"]);

    const none = await seedPartner();
    await ending.endPartnership(none.partner.id, input(none.partner.code), "admin-1");
    await expect(ending.emailPartnerFinalStatement(none.partner.id)).resolves.toEqual({ delivered: false, noAddress: true });

    const failing = await seedPartner({ email: "fails@example.test" });
    await ending.endPartnership(failing.partner.id, input(failing.partner.code), "admin-1");
    vi.stubEnv("AGENTMAIL_API_KEY", "");
    await expect(ending.emailPartnerFinalStatement(failing.partner.id)).resolves.toEqual({ delivered: false, noAddress: false });
    expect((await prisma.affiliateEnding.findUniqueOrThrow({ where: { affiliateId: failing.partner.id } })).emailedAt).toBeNull();
  });

  it("won't email a statement before an ending (409)", async () => {
    const { partner } = await seedPartner({ email: "x@example.test" });
    await expect(ending.emailPartnerFinalStatement(partner.id)).rejects.toMatchObject({ code: "not_ended", status: 409 });
  });
});
