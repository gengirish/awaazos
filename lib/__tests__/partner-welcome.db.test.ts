/**
 * Making a partner's sign-in link and emailing it (lib/partner-welcome.ts): only to
 * the saved address the admin confirmed, refused before the old link is voided, and
 * a failed send keeps the link. DB integration test. Runs only with DROPS_DB_TEST=1
 * against a THROWAWAY Postgres (never production): `npm run test:affiliates:db`.
 */
import { randomBytes } from "node:crypto";

import type { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ENABLED = process.env.DROPS_DB_TEST === "1";

describe.skipIf(!ENABLED)("partner welcome email — DB integration", () => {
  let prisma: PrismaClient;
  let welcome: typeof import("@/lib/partner-welcome-server");
  let login: typeof import("@/lib/partner-login-server");
  const affiliateIds: string[] = [];
  const userIds: string[] = [];
  const fetchMock = vi.fn();

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("partner-welcome.db.test refuses to run against a non-local DATABASE_URL");
    }
    process.env.AUTH_SECRET ??= "db-test-auth-secret";
    ({ prisma } = await import("@/lib/prisma"));
    welcome = await import("@/lib/partner-welcome-server");
    login = await import("@/lib/partner-login-server");
  });

  beforeEach(() => {
    vi.stubEnv("AGENTMAIL_API_KEY", "test-key");
    vi.stubEnv("AGENTMAIL_INBOX_ID", "inbox@example.test");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ message_id: "m1" }), { status: 200 }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    if (!prisma) return;
    if (affiliateIds.length) {
      await prisma.affiliateEnding.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
      await prisma.affiliate.deleteMany({ where: { id: { in: affiliateIds } } });
    }
    if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  const tag = () => randomBytes(5).toString("hex");

  async function seedPartner(opts: { email?: string | null; linked?: boolean } = {}) {
    const t = tag();
    let userId: string | null = null;
    if (opts.linked) {
      const u = await prisma.user.create({ data: { email: `welcome-user-${t}@example.test` } });
      userIds.push(u.id);
      userId = u.id;
    }
    const a = await prisma.affiliate.create({
      data: {
        code: `welcome-${t}`,
        name: `Welcome Partner ${t}`,
        email: opts.email === undefined ? `Welcome-${t}@Example.test` : opts.email,
        shareBps: 1500,
        shareMonths: 24,
        createdById: "db-test",
        userId,
        userLinkedAt: userId ? new Date() : null,
      },
    });
    affiliateIds.push(a.id);
    return a;
  }

  const tokenHash = async (id: string) =>
    (await prisma.affiliate.findUniqueOrThrow({ where: { id }, select: { loginTokenHash: true } })).loginTokenHash;
  const sentBody = () => JSON.parse(fetchMock.mock.calls[0]![1].body as string);

  it("with the confirmed address: makes a working link and emails it, with the link, share and code, to the saved address", async () => {
    const p = await seedPartner();
    const out = await welcome.makePartnerSignInLink(p.id, { confirmEmail: p.email!.toLowerCase() });
    expect(out.emailed).toBe(true);
    expect(await login.loadPartnerLoginLink(out.url.split("/partner-invite/")[1]!)).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = sentBody();
    expect(body.to).toEqual([p.email]);
    expect(body.subject).toBe("Welcome to the AwaazDo partner programme");
    expect(body.text).toContain(out.url);
    expect(body.text).toContain(`/go/${p.code}`);
    expect(body.text).toContain("15% for 24 months");
  });

  it("without confirmEmail: makes the link, sends nothing (the copy-only path)", async () => {
    const p = await seedPartner();
    const out = await welcome.makePartnerSignInLink(p.id, {});
    expect(out.emailed).toBeNull();
    expect(await tokenHash(p.id)).not.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a different address, no saved email or an ended partner is refused before the old link is voided", async () => {
    const p = await seedPartner();
    await welcome.makePartnerSignInLink(p.id, {});
    const before = await tokenHash(p.id);
    await expect(welcome.makePartnerSignInLink(p.id, { confirmEmail: "someone-else@example.test" })).rejects.toMatchObject({
      code: "partner_email_changed",
      status: 409,
    });
    expect(await tokenHash(p.id)).toBe(before);

    const noEmail = await seedPartner({ email: null });
    await expect(welcome.makePartnerSignInLink(noEmail.id, { confirmEmail: "x@example.test" })).rejects.toMatchObject({
      code: "no_partner_email",
      status: 409,
    });
    expect(await tokenHash(noEmail.id)).toBeNull();

    const ended = await seedPartner();
    await prisma.affiliateEnding.create({
      data: {
        affiliateId: ended.id,
        endedBy: "partner_asked",
        recordedById: "db-test",
        earnedPaise: 0,
        heldPaise: 0,
        paidPaise: 0,
        payablePaise: 0,
        storeCount: 0,
        payingStores: 0,
      },
    });
    await expect(welcome.makePartnerSignInLink(ended.id, { confirmEmail: ended.email! })).rejects.toMatchObject({
      code: "affiliate_ended",
      status: 409,
    });
    expect(await tokenHash(ended.id)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(welcome.makePartnerSignInLink("no-such-partner", { confirmEmail: "x@example.test" })).rejects.toMatchObject({
      code: "not_found",
      status: 404,
    });
  });

  it("a partner who already signs in gets the replacement-link email", async () => {
    const p = await seedPartner({ linked: true });
    await welcome.makePartnerSignInLink(p.id, { confirmEmail: p.email! });
    expect(sentBody().subject).toBe("Your new AwaazDo partner sign-in link");
  });

  it("a failed send keeps the new link and says emailed: false", async () => {
    const p = await seedPartner();
    fetchMock.mockResolvedValue(new Response("nope", { status: 500 }));
    const out = await welcome.makePartnerSignInLink(p.id, { confirmEmail: p.email! });
    expect(out.emailed).toBe(false);
    expect(await login.loadPartnerLoginLink(out.url.split("/partner-invite/")[1]!)).not.toBeNull();
  });
});
