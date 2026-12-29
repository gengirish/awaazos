/**
 * The partner terms record (lib/partner-terms.ts rules 2 and 3): accepting writes
 * one AffiliateTermsAcceptance per partner and version, keyed on the signed-in
 * account; the copy goes to that account's own address. DB integration test. Runs
 * only with DROPS_DB_TEST=1 against a THROWAWAY Postgres (never production):
 * `npm run test:affiliates:db`.
 */
import { randomBytes } from "node:crypto";

import type { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { PARTNER_TERMS_SECTIONS, PARTNER_TERMS_VERSION } from "@/lib/partner-terms";

const ENABLED = process.env.DROPS_DB_TEST === "1";

describe.skipIf(!ENABLED)("partner terms — DB integration", () => {
  let prisma: PrismaClient;
  let terms: typeof import("@/lib/partner-terms-server");
  let server: typeof import("@/lib/affiliate-server");
  const affiliateIds: string[] = [];
  const userIds: string[] = [];

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("partner-terms.db.test refuses to run against a non-local DATABASE_URL");
    }
    process.env.AUTH_SECRET ??= "db-test-auth-secret";
    ({ prisma } = await import("@/lib/prisma"));
    terms = await import("@/lib/partner-terms-server");
    server = await import("@/lib/affiliate-server");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    if (!prisma) return;
    if (affiliateIds.length) {
      await prisma.affiliateTermsAcceptance.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
      await prisma.affiliate.deleteMany({ where: { id: { in: affiliateIds } } });
    }
    if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  const tag = () => randomBytes(5).toString("hex");

  /** A partner whose /partner login is a fresh account. */
  async function seedLinkedPartner(shareBps = 1000, shareMonths: number | null = null) {
    const t = tag();
    const user = await prisma.user.create({ data: { email: `terms-${t}@example.test`, name: `Terms ${t}` } });
    userIds.push(user.id);
    const a = await prisma.affiliate.create({
      data: {
        code: `terms-${t}`,
        name: `Terms Partner ${t}`,
        shareBps,
        shareMonths,
        createdById: "db-test",
        userId: user.id,
        userLinkedAt: new Date(),
      },
    });
    affiliateIds.push(a.id);
    return { user, partner: a };
  }

  function stubMail() {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ message_id: "m1" }), { status: 200 }));
    vi.stubEnv("AGENTMAIL_API_KEY", "test-key");
    vi.stubEnv("AGENTMAIL_INBOX_ID", "inbox@example.test");
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("records the acceptance with the partner's share at that moment; accepting again changes nothing", async () => {
    const { user, partner } = await seedLinkedPartner(1500, 24);
    const at = new Date("2026-12-29T06:00:00Z");
    const first = await terms.acceptPartnerTerms(user.id, PARTNER_TERMS_VERSION, at);
    expect(first.alreadyAccepted).toBe(false);
    expect(first.acceptance).toEqual({ version: PARTNER_TERMS_VERSION, acceptedAt: at, emailedAt: null });

    // A later change to the partner's terms does not rewrite the record.
    await prisma.affiliate.update({ where: { id: partner.id }, data: { shareBps: 500 } });
    const again = await terms.acceptPartnerTerms(user.id, PARTNER_TERMS_VERSION, new Date("2027-01-05T00:00:00Z"));
    expect(again.alreadyAccepted).toBe(true);
    expect(again.acceptance.acceptedAt).toEqual(at);

    const rows = await prisma.affiliateTermsAcceptance.findMany({ where: { affiliateId: partner.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: user.id, shareBps: 1500, shareMonths: 24 });
  });

  it("refuses a version that isn't the current one (409) and an account with no partner (404)", async () => {
    const { user } = await seedLinkedPartner();
    await expect(terms.acceptPartnerTerms(user.id, "2020-01-01")).rejects.toMatchObject({
      code: "terms_version_changed",
      status: 409,
      details: { currentVersion: PARTNER_TERMS_VERSION },
    });

    const stranger = await prisma.user.create({ data: { email: `stranger-${tag()}@example.test` } });
    userIds.push(stranger.id);
    await expect(terms.acceptPartnerTerms(stranger.id, PARTNER_TERMS_VERSION)).rejects.toMatchObject({
      code: "not_found",
      status: 404,
    });
    await expect(terms.emailPartnerTermsCopy(stranger.id)).rejects.toMatchObject({ status: 404 });
  });

  it("one partner's account only ever touches its own partner", async () => {
    const a = await seedLinkedPartner();
    const b = await seedLinkedPartner();
    await terms.acceptPartnerTerms(a.user.id, PARTNER_TERMS_VERSION);
    expect(await prisma.affiliateTermsAcceptance.count({ where: { affiliateId: b.partner.id } })).toBe(0);
    await expect(terms.emailPartnerTermsCopy(b.user.id)).rejects.toMatchObject({ code: "terms_not_accepted", status: 409 });
  });

  it("emails the copy to the account's own address and marks it sent", async () => {
    const { user, partner } = await seedLinkedPartner();
    await terms.acceptPartnerTerms(user.id, PARTNER_TERMS_VERSION);
    const fetchMock = stubMail();
    const sentAt = new Date("2026-12-29T07:00:00Z");
    await expect(terms.emailPartnerTermsCopy(user.id, sentAt)).resolves.toEqual({ delivered: true });

    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string);
    expect(body.to).toEqual([user.email]);
    expect(body.text).toContain(`Partner code: ${partner.code}`);
    expect(body.text).toContain(PARTNER_TERMS_SECTIONS.at(-1)!.points[0]!);
    expect(body.text).toContain("/partner/statement");

    const row = await prisma.affiliateTermsAcceptance.findFirstOrThrow({ where: { affiliateId: partner.id } });
    expect(row.emailedAt).toEqual(sentAt);
  });

  it("a failed send leaves emailedAt empty and does not throw", async () => {
    const { user, partner } = await seedLinkedPartner();
    await terms.acceptPartnerTerms(user.id, PARTNER_TERMS_VERSION);
    vi.stubEnv("AGENTMAIL_API_KEY", "");
    await expect(terms.emailPartnerTermsCopy(user.id)).resolves.toEqual({ delivered: false });
    const row = await prisma.affiliateTermsAcceptance.findFirstOrThrow({ where: { affiliateId: partner.id } });
    expect(row.emailedAt).toBeNull();
  });

  it("the partner page and the admin report show the latest acceptance; the record outlives the login", async () => {
    const { user, partner } = await seedLinkedPartner();
    expect((await server.loadPartnerDashboard(user.id))!.termsAccepted).toBeNull();
    await terms.acceptPartnerTerms(user.id, PARTNER_TERMS_VERSION);
    expect((await server.loadPartnerDashboard(user.id))!.termsAccepted).toMatchObject({ version: PARTNER_TERMS_VERSION });

    const { removePartnerLogin } = await import("@/lib/partner-login-server");
    await removePartnerLogin(partner.id);
    const report = (await server.loadAffiliateReport()).find((p) => p.id === partner.id)!;
    expect(report.login).toBeNull();
    expect(report.termsAccepted).toMatchObject({ version: PARTNER_TERMS_VERSION });
  });
});
