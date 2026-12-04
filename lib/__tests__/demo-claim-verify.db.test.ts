/**
 * Merchant-verified claim of store-builder demo stores — DB integration test.
 * Runs only with DROPS_DB_TEST=1 against a THROWAWAY Postgres (never production);
 * recipe in lib/__tests__/drops.db.test.ts, or `npm run test:drops:db`.
 *
 * Calls lib/demo-claim-verify-server.ts directly with a fake WhatsApp sender that
 * captures the code (nothing is sent), and the routes for the session / role
 * checks. Only the session is stubbed.
 */
import { randomBytes } from "node:crypto";

import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ENABLED = process.env.DROPS_DB_TEST === "1";

const h = vi.hoisted(() => {
  // Rate limiters must stay local (fail-open) — never reach a real Upstash.
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  // The real Gupshup sender must never be chosen by a route under test.
  delete process.env.GUPSHUP_API_KEY;
  delete process.env.DEMO_CLAIM_OTP_TEMPLATE;
  return { user: null as null | { id: string; role: "USER" | "SALES" | "ADMIN" | "SUPER_ADMIN" } };
});

vi.mock("@/lib/rbac", () => {
  class AuthError extends Error {
    constructor(
      public status: number,
      message: string,
    ) {
      super(message);
    }
  }
  const RANK = { USER: 0, SALES: 1, ADMIN: 2, SUPER_ADMIN: 3 };
  return {
    AuthError,
    requirePlatformRole: vi.fn(async (required: keyof typeof RANK) => {
      if (!h.user) throw new AuthError(401, "Unauthorized");
      if (RANK[h.user.role] < RANK[required]) throw new AuthError(403, "Forbidden");
      return { user: h.user };
    }),
  };
});

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => (h.user ? { user: { id: h.user.id } } : null)),
}));

const TAG = randomBytes(4).toString("hex");
const ACTOR = `test-claim-${TAG}`;
const BASE = "http://localhost:3000";
const DAY = 24 * 3600_000;

type Sent = { to: string; code: string };

describe.skipIf(!ENABLED)("store-builder demo claim verification — DB integration", () => {
  let prisma: PrismaClient;
  let demo: typeof import("@/lib/demo-store");
  let schema: typeof import("@/lib/demo-store-schema");
  let srv: typeof import("@/lib/demo-claim-verify-server");
  let statusRoute: typeof import("@/app/api/claim-store/[slug]/route");
  let completeRoute: typeof import("@/app/api/claim-store/[slug]/complete/route");
  let confirmRoute: typeof import("@/app/api/admin/demo-claims/[id]/confirm/route");
  let listRoute: typeof import("@/app/api/admin/demo-claims/route");
  const ownerEmail = `demo-owner-claim-${TAG}@example.test`;
  const emails: string[] = [ownerEmail];
  const vendorIds: string[] = [];
  let sent: Sent[] = [];
  const sender = {
    available: true,
    async send(to: string, code: string) {
      sent.push({ to, code });
      return { ok: true };
    },
  };

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("demo-claim-verify.db.test refuses to run against a non-local DATABASE_URL");
    }
    process.env.DEMO_OWNER_EMAIL = ownerEmail;
    process.env.DEMO_CLAIM_INSTAGRAM_HANDLE = "@awaazdo_test";
    process.env.AUTH_URL = BASE;
    if ((process.env.AUTH_SECRET ?? "").length < 32) process.env.AUTH_SECRET = `test-secret-${"y".repeat(32)}`;
    ({ prisma } = await import("@/lib/prisma"));
    demo = await import("@/lib/demo-store");
    schema = await import("@/lib/demo-store-schema");
    srv = await import("@/lib/demo-claim-verify-server");
    statusRoute = await import("@/app/api/claim-store/[slug]/route");
    completeRoute = await import("@/app/api/claim-store/[slug]/complete/route");
    confirmRoute = await import("@/app/api/admin/demo-claims/[id]/confirm/route");
    listRoute = await import("@/app/api/admin/demo-claims/route");
  });

  beforeEach(() => {
    h.user = null;
    sent = [];
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.demoAuditLog.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await prisma.receipt.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await prisma.transaction.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await prisma.vendor.deleteMany({ where: { id: { in: vendorIds } } });
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await prisma.$disconnect();
  });

  // ─── helpers ───────────────────────────────────────────────────────

  let n = 0;
  async function store(opts: { expiresAt?: Date | null; phone?: string | null; instagram?: string | null } = {}) {
    n += 1;
    const input = schema.demoStoreCreateSchema.parse({
      external_ref: `c${TAG}-${n}`,
      profile: {
        name: `Claim Test ${TAG} ${n}`,
        category: "home_bakery",
        ...(opts.phone === null ? {} : { display_phone: opts.phone ?? `+9199999${String(10000 + n).slice(-5)}` }),
        ...(opts.instagram === null ? {} : { instagram: opts.instagram ?? `@claimtest${TAG}${n}` }),
      },
      items: [{ name: "Brownie", price_paise: 8_000 }],
      sample_orders: [
        {
          customer_name: "Ananya",
          customer_phone: "919999900001",
          lines: [{ item: "Brownie", qty: 2 }],
          status: "placed",
          advance_paid_paise: 0,
        },
      ],
    });
    const expiresAt = opts.expiresAt === undefined ? new Date(Date.now() + 14 * DAY) : opts.expiresAt;
    const res = await demo.createDemoStore(input, ACTOR, expiresAt ? { demoExpiresAt: expiresAt } : {});
    vendorIds.push(res.store_id);
    return res;
  }

  async function claimant(label: string, role: "USER" | "SALES" | "ADMIN" = "USER") {
    const email = `claimant-${label}-${TAG}@example.test`;
    emails.push(email);
    const u = await prisma.user.create({ data: { email, name: `Claimant ${label}`, role }, select: { id: true, email: true, name: true } });
    return { ...u, role };
  }

  const slugParams = (slug: string) => ({ params: Promise.resolve({ slug }) });
  const post = (path: string, body: unknown) =>
    new Request(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  async function expectErr(p: Promise<unknown>, status: number, code?: string) {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(demo.DemoStoreError);
    expect((err as InstanceType<typeof demo.DemoStoreError>).status).toBe(status);
    if (code) expect((err as InstanceType<typeof demo.DemoStoreError>).code).toBe(code);
  }

  function wrong(code: string): string {
    return code === "000000" ? "111111" : "000000";
  }

  // ─── tests ─────────────────────────────────────────────────────────

  it("a signed-out caller gets 401; a signed-in claimant without verification can't complete", async () => {
    const s = await store();
    const res = await statusRoute.GET(new Request(`${BASE}/api/claim-store/${s.slug}`), slugParams(s.slug));
    expect(res.status).toBe(401);

    const c = await claimant("noverify");
    h.user = { id: c.id, role: "USER" };
    const ok = await statusRoute.GET(new Request(`${BASE}/api/claim-store/${s.slug}`), slugParams(s.slug));
    expect(ok.status).toBe(200);
    const json = (await ok.json()) as { data: { methods: { method: string; available: boolean }[] } };
    // No Gupshup in this process → WhatsApp shows as unavailable; Instagram is on.
    expect(json.data.methods).toEqual([
      expect.objectContaining({ method: "whatsapp_otp", available: false }),
      expect.objectContaining({ method: "instagram_code", available: true }),
    ]);

    const done = await completeRoute.POST(post(`/api/claim-store/${s.slug}/complete`, {}), slugParams(s.slug));
    expect(done.status).toBe(403);
    expect(((await done.json()) as { error: string }).error).toBe("not_verified");
    const v = await prisma.vendor.findUniqueOrThrow({ where: { id: s.store_id }, select: { isDemo: true } });
    expect(v.isDemo).toBe(true);
  });

  it("WhatsApp: wrong codes count and lock after 5", async () => {
    const s = await store();
    const c = await claimant("lock");
    const started = await srv.startClaimVerification({ slug: s.slug, claimant: c, method: "whatsapp_otp", sender });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.code).toMatch(/^\d{6}$/);
    expect(started.targetLast4).toBe(sent[0]!.to.slice(-4));
    expect(started.instagramCode).toBeNull();
    const real = sent[0]!.code;

    for (let i = 1; i <= 4; i++) {
      await expectErr(srv.checkClaimOtp({ slug: s.slug, claimant: c, code: wrong(real) }), 400, "wrong_code");
    }
    await expectErr(srv.checkClaimOtp({ slug: s.slug, claimant: c, code: wrong(real) }), 410, "locked");
    // Locked: even the right code no longer works.
    await expectErr(srv.checkClaimOtp({ slug: s.slug, claimant: c, code: real }), 410, "locked");
    const row = await prisma.demoClaimVerification.findUniqueOrThrow({ where: { id: started.verificationId } });
    expect(row.attempts).toBe(5);
    expect(row.verifiedAt).toBeNull();
    // Only a hash is stored.
    expect(row.codeHash).not.toContain(real);
    expect(row.codeHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("WhatsApp: an expired code is refused", async () => {
    const s = await store();
    const c = await claimant("expired");
    const t0 = new Date();
    await srv.startClaimVerification({ slug: s.slug, claimant: c, method: "whatsapp_otp", sender, now: t0 });
    const code = sent[0]!.code;
    await expectErr(
      srv.checkClaimOtp({ slug: s.slug, claimant: c, code, now: new Date(t0.getTime() + 11 * 60_000) }),
      410,
      "expired",
    );
  });

  it("WhatsApp: correct code → verified → claim completes, once", async () => {
    const s = await store();
    const c = await claimant("happy");
    await srv.startClaimVerification({ slug: s.slug, claimant: c, method: "whatsapp_otp", sender });
    const code = sent[0]!.code;
    await expectErr(srv.checkClaimOtp({ slug: s.slug, claimant: c, code: wrong(code) }), 400, "wrong_code");
    await expect(srv.checkClaimOtp({ slug: s.slug, claimant: c, code: ` ${code.slice(0, 3)} ${code.slice(3)} ` })).resolves.toEqual({
      verified: true,
    });

    // A different signed-in user can't use this verification.
    const other = await claimant("intruder");
    h.user = { id: other.id, role: "USER" };
    const stolen = await completeRoute.POST(post(`/api/claim-store/${s.slug}/complete`, {}), slugParams(s.slug));
    expect(stolen.status).toBe(403);

    h.user = { id: c.id, role: "USER" };
    const res = await completeRoute.POST(post(`/api/claim-store/${s.slug}/complete`, {}), slugParams(s.slug));
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toContain(`awz_vendor=${s.slug}`);

    const v = await prisma.vendor.findUniqueOrThrow({
      where: { id: s.store_id },
      select: {
        isDemo: true,
        demoExpiresAt: true,
        upiId: true,
        trialEndsAt: true,
        staff: { select: { userId: true, role: true } },
        transactions: { where: { isSample: true }, select: { archivedAt: true } },
      },
    });
    expect(v.isDemo).toBe(false);
    expect(v.demoExpiresAt).toBeNull();
    expect(v.upiId).toBeNull();
    expect(v.trialEndsAt!.getTime()).toBeGreaterThan(Date.now());
    expect(v.staff).toEqual([{ userId: c.id, role: "OWNER" }]); // demo owner removed
    expect(v.transactions.every((t) => t.archivedAt !== null)).toBe(true);

    // Second use: the store is no longer a claimable demo → 404; the verification is burned.
    await expectErr(srv.completeVerifiedClaim({ slug: s.slug, claimant: c }), 404);
    const rows = await prisma.demoClaimVerification.findMany({ where: { vendorId: s.store_id } });
    expect(rows.every((r) => r.usedAt !== null)).toBe(true);
  });

  it("a verification can't be used for another store", async () => {
    const a = await store();
    const b = await store();
    const c = await claimant("cross");
    await srv.startClaimVerification({ slug: a.slug, claimant: c, method: "whatsapp_otp", sender });
    await srv.checkClaimOtp({ slug: a.slug, claimant: c, code: sent[0]!.code });
    await expectErr(srv.checkClaimOtp({ slug: b.slug, claimant: c, code: sent[0]!.code }), 404, "no_pending_code");
    await expectErr(srv.completeVerifiedClaim({ slug: b.slug, claimant: c }), 403, "not_verified");
    const vb = await prisma.vendor.findUniqueOrThrow({ where: { id: b.store_id }, select: { isDemo: true } });
    expect(vb.isDemo).toBe(true);
  });

  it("Instagram: pending until an ADMIN confirms the matching code; SALES gets 404", async () => {
    const s = await store();
    const c = await claimant("insta");
    const started = await srv.startClaimVerification({ slug: s.slug, claimant: c, method: "instagram_code", sender });
    expect(sent).toHaveLength(0); // nothing is sent for Instagram
    expect(started.instagramCode).toMatch(/^AWZ-[23456789A-HJKMNP-Z]{6}$/);
    const code = started.instagramCode!;

    await expectErr(srv.completeVerifiedClaim({ slug: s.slug, claimant: c }), 403, "not_verified");
    const status = await srv.getClaimStatus(s.slug, c, { sender });
    expect(status.verification).toMatchObject({ method: "instagram_code", state: "pending" });

    const confirm = (body: unknown) =>
      confirmRoute.POST(post(`/api/admin/demo-claims/${started.verificationId}/confirm`, body), {
        params: Promise.resolve({ id: started.verificationId }),
      });

    // SALES and USER: 404, as for an unknown route.
    const sales = await claimant("sales", "SALES");
    h.user = { id: sales.id, role: "SALES" };
    expect((await confirm({ code, fromStoreAccount: true })).status).toBe(404);
    expect((await listRoute.GET(new Request(`${BASE}/api/admin/demo-claims`), { params: Promise.resolve({}) })).status).toBe(404);

    const admin = await claimant("admin", "ADMIN");
    h.user = { id: admin.id, role: "ADMIN" };
    const list = await listRoute.GET(new Request(`${BASE}/api/admin/demo-claims`), { params: Promise.resolve({}) });
    const listed = ((await list.json()) as { data: { id: string; storeInstagram: string }[] }).data;
    expect(listed.find((p) => p.id === started.verificationId)?.storeInstagram).toBe(`claimtest${TAG}${n}`);

    // Must tick "came from the store's account"; a wrong code counts.
    expect((await confirm({ code })).status).toBe(400);
    const bad = await confirm({ code: "AWZ-222222", fromStoreAccount: true });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe("wrong_code");
    const ok = await confirm({ code: code.toLowerCase(), fromStoreAccount: true });
    expect(ok.status).toBe(200);
    const row = await prisma.demoClaimVerification.findUniqueOrThrow({ where: { id: started.verificationId } });
    expect(row.verifiedBy).toBe(`admin:${admin.id}`);

    await expect(srv.completeVerifiedClaim({ slug: s.slug, claimant: c })).resolves.toEqual({ slug: s.slug });
    const v = await prisma.vendor.findUniqueOrThrow({ where: { id: s.store_id }, select: { isDemo: true, demoExpiresAt: true } });
    expect(v).toEqual({ isDemo: false, demoExpiresAt: null });
  });

  it("outreach demo stores (no expiry) and lapsed store-builder demo stores are not claimable here", async () => {
    const outreach = await store({ expiresAt: null });
    const c = await claimant("outreach");
    await expectErr(srv.getClaimStatus(outreach.slug, c), 404);
    await expectErr(srv.startClaimVerification({ slug: outreach.slug, claimant: c, method: "instagram_code", sender }), 404);
    await expectErr(srv.completeVerifiedClaim({ slug: outreach.slug, claimant: c }), 404);

    // Verified while live, then the store lapses before completion.
    const lapsing = await store();
    await srv.startClaimVerification({ slug: lapsing.slug, claimant: c, method: "whatsapp_otp", sender });
    await srv.checkClaimOtp({ slug: lapsing.slug, claimant: c, code: sent[0]!.code });
    await prisma.vendor.update({ where: { id: lapsing.store_id }, data: { demoExpiresAt: new Date(Date.now() - 1000) } });
    await expectErr(srv.completeVerifiedClaim({ slug: lapsing.slug, claimant: c }), 404);
    const v = await prisma.vendor.findUniqueOrThrow({ where: { id: lapsing.store_id }, select: { isDemo: true } });
    expect(v.isDemo).toBe(true);
  });

  it("refuses a method the store can't offer, and limits starts per store", async () => {
    const s = await store({ phone: null });
    const c = await claimant("limits");
    await expectErr(srv.startClaimVerification({ slug: s.slug, claimant: c, method: "whatsapp_otp", sender }), 409, "method_unavailable");
    for (let i = 0; i < 5; i++) {
      await srv.startClaimVerification({ slug: s.slug, claimant: c, method: "instagram_code", sender });
    }
    await expectErr(srv.startClaimVerification({ slug: s.slug, claimant: c, method: "instagram_code", sender }), 429, "rate_limited");
    // A new code voided the earlier ones: only the latest is pending.
    const pending = await prisma.demoClaimVerification.count({
      where: { vendorId: s.store_id, verifiedAt: null, usedAt: null, expiresAt: { gt: new Date() } },
    });
    expect(pending).toBe(1);
  });

  it("audit rows hold no phone, code or handle", async () => {
    const rows = await prisma.demoAuditLog.findMany({
      where: { vendorId: { in: vendorIds }, action: { startsWith: "claim" } },
      select: { action: true, actor: true, payload: true },
    });
    const actions = new Set(rows.map((r) => r.action));
    for (const a of ["claim_verify_started", "claim_verify_locked", "claim_verified", "claim"]) expect(actions).toContain(a);
    for (const r of rows) {
      expect(r.actor).toMatch(/^(claim|admin):/);
      const text = JSON.stringify(r.payload ?? {});
      expect(text).not.toMatch(/\d{4,}/); // no phone or OTP digits
      expect(text).not.toMatch(/AWZ-/);
      expect(text).not.toMatch(/claimtest/);
      if (r.payload) expect(Object.keys(r.payload as object)).toEqual(["method"]);
    }
  });
});
