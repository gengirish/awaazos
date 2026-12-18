/**
 * The partner's own page (lib/affiliate.ts rule 10): the single-use sign-in link
 * (lib/partner-login-server.ts) and what /partner reads (loadPartnerDashboard).
 * DB integration test. Runs only with DROPS_DB_TEST=1 against a THROWAWAY
 * Postgres (never production): `npm run test:affiliates:db`.
 */
import { randomBytes } from "node:crypto";

import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LEGAL_VERSION } from "@/lib/legal-version";

const ENABLED = process.env.DROPS_DB_TEST === "1";
const DAY_MS = 86_400_000;

describe.skipIf(!ENABLED)("partner login and page — DB integration", () => {
  let prisma: PrismaClient;
  let login: typeof import("@/lib/partner-login-server");
  let server: typeof import("@/lib/affiliate-server");
  const vendorIds: string[] = [];
  const affiliateIds: string[] = [];
  const userEmails: string[] = [];

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("partner-login.db.test refuses to run against a non-local DATABASE_URL");
    }
    process.env.AUTH_SECRET ??= "db-test-auth-secret";
    ({ prisma } = await import("@/lib/prisma"));
    login = await import("@/lib/partner-login-server");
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
    if (userEmails.length) await prisma.user.deleteMany({ where: { email: { in: userEmails } } });
    await prisma.$disconnect();
  });

  const tag = () => randomBytes(5).toString("hex");
  const tokenOf = (url: string) => url.slice(url.indexOf("/partner-invite/") + "/partner-invite/".length);

  async function seedPartner(name = "Login Test") {
    const t = tag();
    const a = await prisma.affiliate.create({
      data: { code: `login-test-${t}`, name: `${name} ${t}`, shareBps: 2000, shareMonths: 12, createdById: "db-test" },
    });
    affiliateIds.push(a.id);
    return a;
  }

  async function seedUser() {
    const email = `partner-${tag()}@example.test`;
    userEmails.push(email);
    return prisma.user.create({ data: { email, name: "Someone" }, select: { id: true, email: true } });
  }

  /** The AffiliateError a call throws, as `{ code, status }`. */
  async function refusal(p: Promise<unknown>) {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(server.AffiliateError);
    const e = err as InstanceType<typeof server.AffiliateError>;
    return { code: e.code, status: e.status };
  }

  it("a link makes a store-less account, works once, and stores only its hash", async () => {
    const partner = await seedPartner();
    const { url } = await login.createPartnerLoginLink(partner.id);
    const token = tokenOf(url);
    const row = await prisma.affiliate.findUniqueOrThrow({ where: { id: partner.id } });
    expect(row.loginTokenHash).toBe(login.hashPartnerLinkToken(token));
    expect(row.loginTokenHash).not.toContain(token);
    expect(await login.loadPartnerLoginLink(token)).toEqual({ partnerName: partner.name });

    const email = `new-partner-${tag()}@example.test`;
    userEmails.push(email);
    await login.redeemPartnerLinkAsNewUser({ token, name: "Priya", email: email.toUpperCase(), password: "Partner-2026!" });

    const user = await prisma.user.findUniqueOrThrow({
      where: { email },
      select: { id: true, role: true, legalVersion: true, staffMemberships: { select: { id: true } } },
    });
    expect(user.role).toBe("USER");
    expect(user.legalVersion).toBe(LEGAL_VERSION);
    expect(user.staffMemberships).toEqual([]);
    const linked = await prisma.affiliate.findUniqueOrThrow({ where: { id: partner.id } });
    expect(linked.userId).toBe(user.id);
    expect(linked.userLinkedAt).not.toBeNull();
    expect(linked.loginTokenHash).toBeNull();

    expect(await login.loadPartnerLoginLink(token)).toBeNull();
    const again = await seedUser();
    expect(await refusal(login.redeemPartnerLinkAsUser(token, again.id))).toEqual({ code: "invalid_or_expired", status: 400 });
  });

  it("a dead link never says whether an email has an account", async () => {
    const taken = await seedUser();
    const fake = "x".repeat(32);
    expect(
      await refusal(login.redeemPartnerLinkAsNewUser({ token: fake, name: "A", email: taken.email, password: "Partner-2026!" })),
    ).toEqual({ code: "invalid_or_expired", status: 400 });

    const partner = await seedPartner();
    const token = tokenOf((await login.createPartnerLoginLink(partner.id)).url);
    expect(
      await refusal(login.redeemPartnerLinkAsNewUser({ token, name: "A", email: taken.email, password: "Partner-2026!" })),
    ).toEqual({ code: "email_in_use", status: 409 });
    // The refused attempt left the link usable.
    expect(await login.loadPartnerLoginLink(token)).not.toBeNull();
  });

  it("an expired link and a replaced link are dead", async () => {
    const partner = await seedPartner();
    const old = tokenOf((await login.createPartnerLoginLink(partner.id, new Date(Date.now() - 8 * DAY_MS))).url);
    expect(await login.loadPartnerLoginLink(old)).toBeNull();
    const user = await seedUser();
    expect(await refusal(login.redeemPartnerLinkAsUser(old, user.id))).toEqual({ code: "invalid_or_expired", status: 400 });

    const first = tokenOf((await login.createPartnerLoginLink(partner.id)).url);
    const second = tokenOf((await login.createPartnerLoginLink(partner.id)).url);
    expect(await refusal(login.redeemPartnerLinkAsUser(first, user.id))).toEqual({ code: "invalid_or_expired", status: 400 });
    await login.redeemPartnerLinkAsUser(second, user.id);
    expect((await prisma.affiliate.findUniqueOrThrow({ where: { id: partner.id } })).userId).toBe(user.id);
  });

  it("one partner per account; a new link moves the login to another account", async () => {
    const a = await seedPartner("A");
    const b = await seedPartner("B");
    const user = await seedUser();
    await login.redeemPartnerLinkAsUser(tokenOf((await login.createPartnerLoginLink(a.id)).url), user.id);

    const tokenB = tokenOf((await login.createPartnerLoginLink(b.id)).url);
    expect(await refusal(login.redeemPartnerLinkAsUser(tokenB, user.id))).toEqual({
      code: "account_already_partner",
      status: 409,
    });

    const other = await seedUser();
    await login.redeemPartnerLinkAsUser(tokenOf((await login.createPartnerLoginLink(a.id)).url), other.id);
    expect((await prisma.affiliate.findUniqueOrThrow({ where: { id: a.id } })).userId).toBe(other.id);
    expect(await server.loadPartnerDashboard(user.id)).toBeNull();
  });

  it("remove login frees the account and kills an unused link; nothing to remove is 409", async () => {
    const partner = await seedPartner();
    const user = await seedUser();
    await login.redeemPartnerLinkAsUser(tokenOf((await login.createPartnerLoginLink(partner.id)).url), user.id);
    const pending = tokenOf((await login.createPartnerLoginLink(partner.id)).url);

    await login.removePartnerLogin(partner.id);
    const row = await prisma.affiliate.findUniqueOrThrow({ where: { id: partner.id } });
    expect([row.userId, row.loginTokenHash, row.loginTokenExp]).toEqual([null, null, null]);
    expect(await login.loadPartnerLoginLink(pending)).toBeNull();
    expect(await server.loadPartnerDashboard(user.id)).toBeNull();

    expect(await refusal(login.removePartnerLogin(partner.id))).toEqual({ code: "no_login", status: 409 });
    expect(await refusal(login.createPartnerLoginLink("no-such-partner"))).toEqual({ code: "not_found", status: 404 });
  });

  it("deleting the account frees the partner, never the other way round", async () => {
    const partner = await seedPartner();
    const user = await seedUser();
    await login.redeemPartnerLinkAsUser(tokenOf((await login.createPartnerLoginLink(partner.id)).url), user.id);
    await prisma.user.delete({ where: { id: user.id } });
    expect((await prisma.affiliate.findUniqueOrThrow({ where: { id: partner.id } })).userId).toBeNull();
  });

  it("the page shows only the signed-in partner's stores, with status and no amounts per store", async () => {
    const mine = await seedPartner("Mine");
    const theirs = await seedPartner("Theirs");
    const user = await seedUser();
    await login.redeemPartnerLinkAsUser(tokenOf((await login.createPartnerLoginLink(mine.id)).url), user.id);

    const store = async (affiliateId: string, extra: { trialEndsAt?: Date; charged?: boolean } = {}) => {
      const t = tag();
      const v = await prisma.vendor.create({
        data: {
          slug: `login-test-${t}`,
          name: `Store ${t}`,
          ownerName: "Owner",
          email: `owner-${t}@example.test`,
          phone: "+919876543210",
          trialEndsAt: extra.trialEndsAt ?? null,
          plan: extra.charged ? "STARTER" : "FREE",
          planExpiresAt: extra.charged ? new Date(Date.now() + 20 * DAY_MS) : null,
          settings: { create: {} },
        },
      });
      vendorIds.push(v.id);
      await prisma.affiliateReferral.create({ data: { vendorId: v.id, affiliateId, shareBps: 2000, shareMonths: 12 } });
      if (extra.charged) {
        await prisma.subscriptionEvent.create({
          data: {
            vendorId: v.id,
            razorpayEventId: `evt_login_${t}`,
            event: "subscription.charged",
            subscriptionId: `sub_login_${t}`,
            paymentId: `pay_login_${t}`,
            amountPaise: 590_000,
            status: "active",
            createdAt: new Date(Date.now() - 40 * DAY_MS),
          },
        });
      }
      return v;
    };
    const paying = await store(mine.id, { charged: true });
    const onTrial = await store(mine.id, { trialEndsAt: new Date(Date.now() + 10 * DAY_MS) });
    const locked = await store(mine.id, { trialEndsAt: new Date(Date.now() - DAY_MS) });
    const notMine = await store(theirs.id, { charged: true });

    const page = await server.loadPartnerDashboard(user.id);
    expect(page).not.toBeNull();
    expect(page!.code).toBe(mine.code);
    const byName = new Map(page!.stores.map((s) => [s.name, s]));
    expect(byName.get(paying.name)?.status).toBe("paying");
    expect(byName.get(onTrial.name)?.status).toBe("trial");
    expect(byName.get(locked.name)?.status).toBe("not_paying");
    expect(byName.has(notMine.name)).toBe(false);
    expect(page!.stores).toHaveLength(3);
    expect(page!.payingStores).toBe(1);
    // ₹5,900 incl. GST → ₹5,000 → 20% = ₹1,000, 40 days old so payable.
    expect(page!.balance).toEqual({ earnedPaise: 100_000, heldPaise: 0, paidPaise: 0, payablePaise: 100_000 });

    // Nothing about the owner or the money per store leaves the loader.
    const keys = new Set(page!.stores.flatMap((s) => Object.keys(s)));
    expect([...keys].sort()).toEqual(["firstPaidAt", "name", "shareEndsAt", "signedUpAt", "status", "terms"]);
    const text = JSON.stringify(page);
    for (const v of [paying, onTrial, locked]) {
      expect(text).not.toContain(v.email!);
      expect(text).not.toContain(v.slug);
      expect(text).not.toContain(v.id);
    }
    expect(text).not.toContain("+919876543210");
  });
});
