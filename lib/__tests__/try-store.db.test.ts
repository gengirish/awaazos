/**
 * Instant demo store (/try) — DB integration test. Runs only with DROPS_DB_TEST=1
 * against a THROWAWAY Postgres (never production); recipe in
 * lib/__tests__/drops.db.test.ts, or `npm run test:drops:db`.
 *
 * The model is a fake (no network, no spend); everything after it is real: the
 * create, the fixture, the creator token, the pipeline exclusion and the route.
 */
import { createHash } from "node:crypto";

import type { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { LEGAL_VERSION } from "@/lib/legal-version";

const ENABLED = process.env.DROPS_DB_TEST === "1";

const fake = vi.hoisted(() => {
  // Rate limiters and the model-call counter must stay local — never reach a real Upstash.
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  return { outputs: [] as unknown[], calls: 0 };
});

vi.mock("@/lib/store-builder/model-client", () => ({
  anthropicModelClient: () => ({
    async callTool() {
      fake.calls++;
      if (fake.outputs.length === 0) throw new Error("fake model: no output queued");
      return fake.outputs.shift();
    },
  }),
}));

// The keep route reads the session only in "signed_in" mode; these tests use "new". Auth.js itself
// doesn't load under Vitest.
vi.mock("@/lib/auth", () => ({ auth: async () => null }));

const NOW = new Date("2026-12-16T04:30:00.000Z");
const PROMPT = "I make eggless cakes and brownies in Kondapur, orders by Friday";

function item(name: string, rupees: number, picture: string | null = null) {
  return { name, description: `${name}, made fresh.`, rupees, section: "Bakes", picture };
}

function goodOutput(storeName = "Kondapur Eggless Bakes") {
  return {
    decision: "make",
    template: "bakery",
    store_name: storeName,
    tagline: "Eggless cakes and brownies, baked to order",
    city: "Kondapur",
    items: [item("Eggless Chocolate Cake", 650, "cake"), item("Fudge Brownies", 300, "brownie"), item("Tea Cake", 250)],
    add_on: item("Chocolate Cookie", 60, "cookies"),
    preorder: {
      title: "Weekend Bakes",
      note: "A small batch for the weekend.",
      closes_on: "friday",
      items: [{ ...item("Red Velvet Cake", 750, "cake"), batch_size: 4 }],
    },
  };
}

describe.skipIf(!ENABLED)("instant demo store — DB integration", () => {
  let prisma: PrismaClient;
  let server: typeof import("@/lib/try-store-server");
  let pipeline: typeof import("@/lib/admin-demo-stores");
  let route: typeof import("@/app/api/try-store/route");
  let demoStore: typeof import("@/lib/demo-store");
  let keepRoute: typeof import("@/app/api/try-store/keep/route");
  const ownerEmail = `try-owner-${Date.now()}@example.test`;

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("try-store.db.test refuses to run against a non-local DATABASE_URL");
    }
    process.env.DEMO_OWNER_EMAIL = ownerEmail;
    process.env.AUTH_URL = "http://localhost:3000";
    ({ prisma } = await import("@/lib/prisma"));
    server = await import("@/lib/try-store-server");
    pipeline = await import("@/lib/admin-demo-stores");
    route = await import("@/app/api/try-store/route");
    demoStore = await import("@/lib/demo-store");
    keepRoute = await import("@/app/api/try-store/keep/route");
  });

  beforeEach(() => {
    fake.outputs = [];
    fake.calls = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.TRY_STORE_ENABLED;
    delete process.env.TURNSTILE_SECRET_KEY;
  });

  afterAll(async () => {
    if (!prisma) return;
    const vendors = await prisma.vendor.findMany({
      where: { OR: [{ demoExternalRef: { startsWith: "try-" } }, { demoExternalRef: { startsWith: "ttry-" } }] },
      select: { id: true },
    });
    await prisma.vendor.deleteMany({ where: { id: { in: vendors.map((v) => v.id) } } });
    await prisma.demoAuditLog.deleteMany({
      where: { OR: [{ actor: "try" }, { actor: "admin:test" }, { actor: { startsWith: "try:" } }] },
    });
    await prisma.user.deleteMany({ where: { OR: [{ email: ownerEmail }, { email: { startsWith: "try-keep-" } }] } });
    await prisma.$disconnect();
  });

  it("writes a public store: demo, expiring, random link, items, pre-order, plan, token", async () => {
    fake.outputs.push(goodOutput());
    const result = await server.generateDemoStore({ category: "kitchen", prompt: PROMPT }, { kind: "public" }, { now: NOW });

    expect(result.externalRef).toMatch(/^try-[0-9a-f]{18}$/);
    // A stranger's store never takes the name's own link.
    expect(result.slug).not.toBe("kondapur-eggless-bakes");
    expect(result.expiresAt?.toISOString()).toBe("2026-12-23T04:30:00.000Z");
    expect(result.creatorToken).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const v = await prisma.vendor.findUniqueOrThrow({
      where: { demoExternalRef: result.externalRef },
      include: {
        settings: true,
        menuItems: { orderBy: { name: "asc" } },
        drops: { include: { items: true } },
        offers: true,
        selfServeDemo: true,
        staff: true,
      },
    });
    expect(v.isDemo).toBe(true);
    expect(v.upiId).toBe("demo@upi");
    expect(v.name).toBe("Kondapur Eggless Bakes");
    expect(v.city).toBe("Kondapur");
    expect(v.settings?.publishStorefront).toBe(true);
    expect(v.settings?.whatsappNumber).toBeNull();
    expect(v.settings?.instagramHandle).toBeNull();
    expect(v.staff).toHaveLength(1);
    const byName = new Map(v.menuItems.map((m) => [m.name, m]));
    expect(byName.get("Eggless Chocolate Cake")?.priceInPaise).toBe(65_000);
    expect(byName.get("Eggless Chocolate Cake")?.imageUrl).toBe("/food/cake.webp");
    expect(byName.get("Tea Cake")?.imageUrl).toBeNull();
    expect(byName.get("Red Velvet Cake")?.showOnline).toBe(false);
    expect(v.drops).toHaveLength(1);
    expect(v.drops[0]!.status).toBe("OPEN");
    expect(v.drops[0]!.items[0]!.maxQty).toBe(4);
    expect(v.offers.map((o) => o.name)).toEqual(["Free Chocolate Cookie"]);
    expect(v.selfServeDemo?.creatorTokenHash).toBe(createHash("sha256").update(result.creatorToken!).digest("hex"));
    expect(v.selfServeDemo?.category).toBe("kitchen");

    const audit = await prisma.demoAuditLog.findFirstOrThrow({ where: { externalRef: result.externalRef, action: "create" } });
    expect(audit.actor).toBe("try");

    const listed = await pipeline.listDemoPipeline();
    expect(listed.some((r) => r.demoExternalRef === result.externalRef)).toBe(false);
  });

  it("asks the model once more when its first answer can't be used", async () => {
    fake.outputs.push({ decision: "make", store_name: "x", items: [] }, goodOutput("Second Try Bakes"));
    const result = await server.generateDemoStore({ category: "kitchen", prompt: PROMPT }, { kind: "public" }, { now: NOW });
    expect(fake.calls).toBe(2);
    expect(result.storeName).toBe("Second Try Bakes");
  });

  it("writes nothing when the model refuses", async () => {
    const before = await prisma.vendor.count();
    fake.outputs.push({ ...goodOutput(), decision: "brand" });
    await expect(server.generateDemoStore({ category: "kitchen", prompt: PROMPT }, { kind: "public" }, { now: NOW })).rejects.toMatchObject({
      code: "refused",
    });
    expect(fake.calls).toBe(1);
    expect(await prisma.vendor.count()).toBe(before);
  });

  it("writes an outreach store into the pipeline, never twice on one ref", async () => {
    const ref = `ttry-${Date.now()}`;
    fake.outputs.push(goodOutput("Admin Built Bakes"));
    const result = await server.generateDemoStore(
      { category: "kitchen", prompt: PROMPT },
      { kind: "admin", actor: "admin:test", externalRef: ref, contactName: "Meera" },
      { now: NOW },
    );
    expect(result.slug).toBe("admin-built-bakes");
    expect(result.expiresAt).toBeNull();
    expect(result.creatorToken).toBeNull();
    const v = await prisma.vendor.findUniqueOrThrow({ where: { demoExternalRef: ref }, include: { selfServeDemo: true } });
    expect(v.demoExpiresAt).toBeNull();
    expect(v.selfServeDemo).toBeNull();
    expect((await pipeline.listDemoPipeline()).some((r) => r.demoExternalRef === ref)).toBe(true);

    fake.outputs.push(goodOutput("Again"));
    await expect(
      server.generateDemoStore({ category: "kitchen", prompt: PROMPT }, { kind: "admin", actor: "admin:test", externalRef: ref }, { now: NOW }),
    ).rejects.toMatchObject({ code: "ref_taken" });
    // Checked before any model call.
    expect(fake.calls).toBe(1);
  });

  describe("POST /api/try-store", () => {
    const body = { category: "kitchen", prompt: PROMPT, turnstileToken: "tok" };
    const post = (b: unknown = body, cookie?: string) =>
      route.POST(
        new NextRequest("http://localhost:3000/api/try-store", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9", ...(cookie ? { cookie } : {}) },
          body: JSON.stringify(b),
        }),
      );
    const turnstile = (success: boolean) =>
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success }), { status: 200 })));

    it("is not there while the flag is off", async () => {
      expect((await post()).status).toBe(404);
    });

    it("refuses without Turnstile configured, or when it fails", async () => {
      process.env.TRY_STORE_ENABLED = "1";
      expect((await post()).status).toBe(503);
      process.env.TURNSTILE_SECRET_KEY = "secret";
      turnstile(false);
      expect((await post()).status).toBe(403);
      expect(fake.calls).toBe(0);
    });

    it("rejects a malformed body before Turnstile", async () => {
      process.env.TRY_STORE_ENABLED = "1";
      process.env.TURNSTILE_SECRET_KEY = "secret";
      const fetchSpy = vi.fn();
      vi.stubGlobal("fetch", fetchSpy);
      const res = await post({ ...body, prompt: "cake" });
      expect(res.status).toBe(400);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("makes the store and adds its token to the cookie", async () => {
      process.env.TRY_STORE_ENABLED = "1";
      process.env.TURNSTILE_SECRET_KEY = "secret";
      turnstile(true);
      fake.outputs.push(goodOutput("Cookie Test Bakes"));
      const earlier = "a".repeat(43);
      const res = await post(body, `awz_try=${earlier}`);
      expect(res.status).toBe(201);
      const json = (await res.json()) as { data: { slug: string; url: string; storeName: string; expiresAt: string } };
      expect(json.data.storeName).toBe("Cookie Test Bakes");
      expect(json.data.url).toBe(`http://localhost:3000/s/${json.data.slug}`);
      const setCookie = res.headers.get("set-cookie") ?? "";
      expect(setCookie).toMatch(/awz_try=[A-Za-z0-9_-]{43}\.a{43}/);
      expect(setCookie.toLowerCase()).toContain("httponly");
      // The token in the cookie is the one the store's row was hashed from.
      const token = /awz_try=([A-Za-z0-9_-]{43})/.exec(setCookie)![1]!;
      const row = await prisma.selfServeDemo.findUnique({
        where: { creatorTokenHash: createHash("sha256").update(token).digest("hex") },
        select: { vendor: { select: { slug: true } } },
      });
      expect(row?.vendor.slug).toBe(json.data.slug);
    });

    it("answers a refusal with its code and words", async () => {
      process.env.TRY_STORE_ENABLED = "1";
      process.env.TURNSTILE_SECRET_KEY = "secret";
      turnstile(true);
      fake.outputs.push({ ...goodOutput(), decision: "too_vague" });
      const res = await post();
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ error: "too_vague" });
    });
  });

  describe("Keep this store (keepSelfServeDemoStore, POST /api/try-store/keep)", () => {
    const sha = (t: string) => createHash("sha256").update(t).digest("hex");
    const email = (tag: string) => `try-keep-${tag}-${Date.now()}@example.test`;
    const PASSWORD = "Brownie-batch-42";

    async function made(name: string, now = NOW) {
      fake.outputs.push(goodOutput(name));
      const r = await server.generateDemoStore({ category: "kitchen", prompt: PROMPT }, { kind: "public" }, { now });
      return { slug: r.slug, ref: r.externalRef, token: r.creatorToken! };
    }
    const KEEP_NOW = new Date(NOW.getTime() + 60 * 60 * 1000);

    it("a new account keeps its own store: owner, trial, no expiry, token spent", async () => {
      const s = await made("Kept By Asha Bakes");
      const asha = email("asha");
      const kept = await demoStore.keepSelfServeDemoStore(
        { slug: s.slug, creatorTokenHashes: [sha("b".repeat(43)), sha(s.token)], account: { kind: "new", name: "Asha", email: asha.toUpperCase(), password: PASSWORD } },
        KEEP_NOW,
      );
      expect(kept).toEqual({ slug: s.slug, email: asha });

      const v = await prisma.vendor.findUniqueOrThrow({
        where: { slug: s.slug },
        include: { staff: { include: { user: { select: { email: true } } } }, selfServeDemo: true },
      });
      expect(v.isDemo).toBe(false);
      expect(v.demoExpiresAt).toBeNull();
      expect(v.ownerName).toBe("Asha");
      expect(v.email).toBe(asha);
      expect(v.onboardingDone).toBe(false);
      expect(v.trialEndsAt!.getTime()).toBeGreaterThanOrEqual(KEEP_NOW.getTime() + 30 * 24 * 60 * 60 * 1000);
      expect(v.staff.map((m) => [m.user.email, m.role])).toEqual([[asha, "OWNER"]]);
      expect(v.selfServeDemo).toBeNull();
      // Her two ticks, recorded with the time she kept it.
      const user = await prisma.user.findUniqueOrThrow({ where: { email: asha } });
      expect(user.legalAcceptedAt).toEqual(KEEP_NOW);
      expect(user.legalVersion).toBe(LEGAL_VERSION);
      const claim = await prisma.demoAuditLog.findFirstOrThrow({ where: { externalRef: s.ref, action: "claim" } });
      expect(claim.actor).toMatch(/^try:/);

      // Kept already: the same token proves nothing now.
      await expect(
        demoStore.keepSelfServeDemoStore(
          { slug: s.slug, creatorTokenHashes: [sha(s.token)], account: { kind: "new", name: "Asha", email: email("again"), password: PASSWORD } },
          KEEP_NOW,
        ),
      ).rejects.toMatchObject({ status: 404, code: "not_found" });
    });

    it("someone else's token, no token, or an expired store is the same 404", async () => {
      const s = await made("Not Yours Bakes");
      const other = await made("Other Maker Bakes");
      const account = { kind: "new" as const, name: "Ravi", email: email("ravi"), password: PASSWORD };
      for (const [hashes, now] of [
        [[sha(other.token)], KEEP_NOW],
        [[], KEEP_NOW],
        [[sha(s.token)], new Date(NOW.getTime() + 8 * 24 * 60 * 60 * 1000)],
      ] as const) {
        await expect(demoStore.keepSelfServeDemoStore({ slug: s.slug, creatorTokenHashes: hashes, account }, now)).rejects.toMatchObject({
          status: 404,
          code: "not_found",
        });
      }
      expect(await prisma.user.findUnique({ where: { email: account.email } })).toBeNull();
      expect((await prisma.vendor.findUniqueOrThrow({ where: { slug: s.slug } })).isDemo).toBe(true);
    });

    it("refuses a taken email, a weak password and the demo account, keeping nothing", async () => {
      const s = await made("Refusals Bakes");
      const taken = email("taken");
      await prisma.user.create({ data: { email: taken, name: "Taken", role: "USER" } });
      const keep = (account: import("@/lib/demo-store").KeepAccount) =>
        demoStore.keepSelfServeDemoStore({ slug: s.slug, creatorTokenHashes: [sha(s.token)], account }, KEEP_NOW);

      await expect(keep({ kind: "new", name: "T", email: taken, password: PASSWORD })).rejects.toMatchObject({ status: 409, code: "email_in_use" });
      await expect(keep({ kind: "new", name: "T", email: email("weak"), password: "password" })).rejects.toMatchObject({
        status: 400,
        code: "weak_password",
      });
      await expect(keep({ kind: "new", name: "T", email: ownerEmail, password: PASSWORD })).rejects.toMatchObject({ status: 409 });
      await expect(keep({ kind: "signed_in", userId: "x", name: null, email: ownerEmail })).rejects.toMatchObject({
        status: 409,
        code: "not_allowed",
      });
      expect(await prisma.selfServeDemo.count({ where: { vendor: { slug: s.slug } } })).toBe(1);
    });

    it("a signed-in account keeps it under its own name", async () => {
      const s = await made("Signed In Bakes");
      const user = await prisma.user.create({ data: { email: email("meera"), name: "Meera", role: "USER" } });
      await demoStore.keepSelfServeDemoStore(
        { slug: s.slug, creatorTokenHashes: [sha(s.token)], account: { kind: "signed_in", userId: user.id, name: user.name, email: user.email } },
        KEEP_NOW,
      );
      const staff = await prisma.staffMember.findMany({ where: { vendor: { slug: s.slug } }, select: { userId: true, role: true } });
      expect(staff).toEqual([{ userId: user.id, role: "OWNER" }]);
    });

    it("the route: 404 while off or without the maker's cookie, 200 and awz_vendor with it", async () => {
      // Made now, so the route's own clock is inside the store's 7 days.
      const s = await made("Route Kept Bakes", new Date());
      const post = (cookie?: string) =>
        keepRoute.POST(
          new NextRequest("http://localhost:3000/api/try-store/keep", {
            method: "POST",
            headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.10", ...(cookie ? { cookie } : {}) },
            body: JSON.stringify({ mode: "new", slug: s.slug, name: "Lata", email: email("lata"), password: PASSWORD, acceptedTerms: true, acceptedPrivacy: true }),
          }),
        );

      expect((await post(`awz_try=${s.token}`)).status).toBe(404);
      process.env.TRY_STORE_ENABLED = "1";
      expect((await post()).status).toBe(404);
      expect((await post(`awz_try=${"c".repeat(43)}`)).status).toBe(404);
      const res = await post(`awz_try=${"c".repeat(43)}.${s.token}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: { slug: s.slug } });
      expect(res.headers.get("set-cookie") ?? "").toContain(`awz_vendor=${s.slug}`);
    });
  });
});
