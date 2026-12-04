/**
 * Store-builder API keys, bearer auth and daily quotas — DB integration test. Runs only
 * with DROPS_DB_TEST=1 against a THROWAWAY Postgres (never production); recipe in
 * lib/__tests__/drops.db.test.ts, or `npm run test:drops:db`.
 *
 * Every write is real. Only the session (requirePlatformRole) is stubbed, and the rate
 * limiters stay local (fail-open, no Upstash).
 */
import { randomBytes } from "node:crypto";

import type { PrismaClient, UserRole } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ENABLED = process.env.DROPS_DB_TEST === "1";

const h = vi.hoisted(() => {
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  return { session: null as null | { id: string; role: "USER" | "SALES" | "ADMIN" | "SUPER_ADMIN" } };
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
      if (!h.session) throw new AuthError(401, "Unauthorized");
      if (RANK[h.session.role] < RANK[required]) throw new AuthError(403, "Forbidden");
      return { user: { ...h.session } };
    }),
  };
});

const TAG = randomBytes(4).toString("hex");
const DAY_MS = 24 * 60 * 60 * 1000;

describe.skipIf(!ENABLED)("store-builder API keys, auth and quotas — DB integration", () => {
  let prisma: PrismaClient;
  let keys: typeof import("@/lib/store-builder/api-keys-server");
  let pure: typeof import("@/lib/store-builder/api-keys");
  let auth: typeof import("@/lib/store-builder/auth-server");
  let quota: typeof import("@/lib/store-builder/quota-server");
  let collection: typeof import("@/app/api/admin/mcp-keys/route");
  let item: typeof import("@/app/api/admin/mcp-keys/[id]/route");
  let StoreBuilderError: typeof import("@/lib/store-builder/errors").StoreBuilderError;
  let SCOPE: string;

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    // Belt and braces: this test writes rows. Refuse anything that isn't local.
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("store-builder-auth.db.test refuses to run against a non-local DATABASE_URL");
    }
    process.env.AUTH_SECRET ??= "db-test-auth-secret";
    ({ prisma } = await import("@/lib/prisma"));
    keys = await import("@/lib/store-builder/api-keys-server");
    pure = await import("@/lib/store-builder/api-keys");
    auth = await import("@/lib/store-builder/auth-server");
    quota = await import("@/lib/store-builder/quota-server");
    collection = await import("@/app/api/admin/mcp-keys/route");
    item = await import("@/app/api/admin/mcp-keys/[id]/route");
    ({ StoreBuilderError } = await import("@/lib/store-builder/errors"));
    ({ SCOPE_DEMO_STORE_CREATE: SCOPE } = await import("@/lib/store-builder/types"));
  });

  afterAll(async () => {
    if (!prisma) return;
    // Keys and drafts cascade with their user.
    await prisma.user.deleteMany({ where: { email: { endsWith: `@sb-auth-${TAG}.test` } } });
    await prisma.$disconnect();
  });

  beforeEach(() => {
    h.session = null;
    delete process.env.STORE_BUILDER_DAILY_DRAFT_CAP;
    delete process.env.STORE_BUILDER_DAILY_STORE_CAP;
  });

  let n = 0;
  async function makeUser(role: UserRole) {
    n += 1;
    return prisma.user.create({
      data: { email: `u${n}-${randomBytes(3).toString("hex")}@sb-auth-${TAG}.test`, name: `SB ${role} ${n}`, role },
      select: { id: true, role: true },
    });
  }

  async function addDrafts(
    count: number,
    data: { ownerUserId: string; apiKeyId: string | null; createdAt?: Date; status?: "OPEN" | "COMMITTED" | "DISCARDED"; committedAt?: Date | null },
  ) {
    await prisma.storeDraft.createMany({
      data: Array.from({ length: count }, () => ({
        ownerUserId: data.ownerUserId,
        apiKeyId: data.apiKeyId,
        channel: data.apiKeyId ? "mcp" : "web_chat",
        status: data.status ?? "OPEN",
        draft: {},
        previewNonce: randomBytes(8).toString("hex"),
        expiresAt: new Date(Date.now() + 7 * DAY_MS),
        createdAt: data.createdAt ?? new Date(),
        committedAt: data.committedAt ?? null,
      })),
    });
  }

  async function rejection(p: Promise<unknown>) {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(StoreBuilderError);
    return err as InstanceType<typeof StoreBuilderError>;
  }

  const req = (url: string, init?: RequestInit) => new Request(`http://localhost:3000${url}`, init);
  const post = (body: unknown) =>
    collection.POST(
      req("/api/admin/mcp-keys", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      { params: Promise.resolve({}) },
    );
  const del = (id: string) =>
    item.DELETE(req(`/api/admin/mcp-keys/${id}`, { method: "DELETE" }), { params: Promise.resolve({ id }) });

  // ─── Bearer auth ────────────────────────────────────────────────────

  it("accepts a live key and returns its Caller", async () => {
    const user = await makeUser("SALES");
    const { key, summary } = await keys.createApiKey(user, "laptop");
    const caller = await auth.authenticateBearer(`Bearer ${key}`);
    expect(caller).toEqual({ userId: user.id, apiKeyId: summary.id, scopes: [SCOPE], channel: "mcp" });
    expect(() => auth.requireScope(caller, SCOPE)).not.toThrow();
    const scopeErr = (() => {
      try {
        auth.requireScope(caller, "demo_store:delete");
      } catch (e) {
        return e as InstanceType<typeof StoreBuilderError>;
      }
      return null;
    })();
    expect(scopeErr?.code).toBe("forbidden_scope");
    expect(scopeErr?.status).toBe(403);
  });

  it("rejects missing, malformed, wrong and revoked keys with one identical error", async () => {
    const user = await makeUser("SALES");
    const { key, summary } = await keys.createApiKey(user, "to revoke");
    await keys.revokeApiKey(user, summary.id);

    const errors = await Promise.all([
      rejection(auth.authenticateBearer(null)),
      rejection(auth.authenticateBearer("")),
      rejection(auth.authenticateBearer(`Basic ${key}`)),
      rejection(auth.authenticateBearer("Bearer nonsense")),
      rejection(auth.authenticateBearer(`Bearer ${pure.generateApiKey()}`)),
      rejection(auth.authenticateBearer(`Bearer ${key}`)),
    ]);
    for (const e of errors) {
      expect(e.code).toBe("unauthorized");
      expect(e.status).toBe(401);
      expect(e.message).toBe(auth.UNAUTHORIZED_MESSAGE);
      expect(e.message).not.toContain(key);
    }
  });

  it("rejects a key whose owner was demoted to USER, re-reading the role every call", async () => {
    const user = await makeUser("SALES");
    const { key } = await keys.createApiKey(user, "demote me");
    await expect(auth.authenticateBearer(`Bearer ${key}`)).resolves.toMatchObject({ userId: user.id });

    await prisma.user.update({ where: { id: user.id }, data: { role: "USER" } });
    const err = await rejection(auth.authenticateBearer(`Bearer ${key}`));
    expect(err.code).toBe("unauthorized");
    expect(err.message).toBe(auth.UNAUTHORIZED_MESSAGE);

    await prisma.user.update({ where: { id: user.id }, data: { role: "ADMIN" } });
    await expect(auth.authenticateBearer(`Bearer ${key}`)).resolves.toMatchObject({ userId: user.id });
  });

  it("writes lastUsedAt at most once a minute", async () => {
    const user = await makeUser("SALES");
    const { key, summary } = await keys.createApiKey(user, "usage");
    const t0 = new Date(Date.now() - 10 * 60_000);
    const read = async () =>
      (await prisma.mcpApiKey.findUniqueOrThrow({ where: { id: summary.id }, select: { lastUsedAt: true } })).lastUsedAt;

    await auth.authenticateBearer(`Bearer ${key}`, { now: t0 });
    expect((await read())?.getTime()).toBe(t0.getTime());
    await auth.authenticateBearer(`Bearer ${key}`, { now: new Date(t0.getTime() + 30_000) });
    expect((await read())?.getTime()).toBe(t0.getTime());
    const t2 = new Date(t0.getTime() + 90_000);
    await auth.authenticateBearer(`Bearer ${key}`, { now: t2 });
    expect((await read())?.getTime()).toBe(t2.getTime());
  });

  // ─── Quotas ─────────────────────────────────────────────────────────

  it("blocks the next draft at the key's daily cap; drafts older than 24 h don't count", async () => {
    const user = await makeUser("SALES");
    const { summary } = await keys.createApiKey(user, "capped", { dailyDraftCap: 3 });
    const caller = { userId: user.id, apiKeyId: summary.id, scopes: [SCOPE], channel: "mcp" as const };

    await addDrafts(5, { ownerUserId: user.id, apiKeyId: summary.id, createdAt: new Date(Date.now() - DAY_MS - 60_000) });
    await addDrafts(2, { ownerUserId: user.id, apiKeyId: summary.id });
    await expect(quota.assertDraftQuota(caller)).resolves.toBeUndefined();

    await addDrafts(1, { ownerUserId: user.id, apiKeyId: summary.id });
    const err = await rejection(quota.assertDraftQuota(caller));
    expect(err.code).toBe("quota_exceeded");
    expect(err.status).toBe(429);
    expect(err.message).toContain("3 drafts");
    expect(err.message).toMatch(/\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2} IST/);
    expect(err.details).toMatchObject({ cap: 3, used: 3 });

    // Another key of the same user has its own allowance.
    const other = await keys.createApiKey(user, "second");
    await expect(quota.assertDraftQuota({ ...caller, apiKeyId: other.summary.id })).resolves.toBeUndefined();
  });

  it("uses the default draft cap when the key has none", async () => {
    process.env.STORE_BUILDER_DAILY_DRAFT_CAP = "2";
    const user = await makeUser("SALES");
    const { summary } = await keys.createApiKey(user, "default cap");
    const caller = { userId: user.id, apiKeyId: summary.id, scopes: [SCOPE], channel: "mcp" as const };
    await addDrafts(2, { ownerUserId: user.id, apiKeyId: summary.id });
    expect((await rejection(quota.assertDraftQuota(caller))).details).toMatchObject({ cap: 2 });
  });

  it("counts the chat page per user (apiKeyId null), separately from the user's keys", async () => {
    process.env.STORE_BUILDER_DAILY_DRAFT_CAP = "2";
    const user = await makeUser("ADMIN");
    const { summary } = await keys.createApiKey(user, "mcp");
    const chat = { userId: user.id, apiKeyId: null, scopes: [SCOPE], channel: "web_chat" as const };
    await addDrafts(3, { ownerUserId: user.id, apiKeyId: summary.id });
    await expect(quota.assertDraftQuota(chat)).resolves.toBeUndefined();
    await addDrafts(2, { ownerUserId: user.id, apiKeyId: null });
    expect((await rejection(quota.assertDraftQuota(chat))).code).toBe("quota_exceeded");
  });

  it("caps open drafts per user", async () => {
    process.env.STORE_BUILDER_DAILY_DRAFT_CAP = "500";
    const { MAX_OPEN_DRAFTS_PER_USER } = await import("@/lib/store-builder/constants");
    const user = await makeUser("SALES");
    const caller = { userId: user.id, apiKeyId: null, scopes: [SCOPE], channel: "web_chat" as const };
    await addDrafts(MAX_OPEN_DRAFTS_PER_USER, { ownerUserId: user.id, apiKeyId: null, createdAt: new Date(Date.now() - 2 * DAY_MS) });
    const err = await rejection(quota.assertDraftQuota(caller));
    expect(err.code).toBe("quota_exceeded");
    expect(err.message).toContain("open drafts");
  });

  it("blocks the next store at the daily store cap, counting committed drafts by committedAt", async () => {
    const user = await makeUser("SALES");
    const { summary } = await keys.createApiKey(user, "stores", { dailyStoreCap: 2 });
    const caller = { userId: user.id, apiKeyId: summary.id, scopes: [SCOPE], channel: "mcp" as const };
    const old = new Date(Date.now() - 2 * DAY_MS);
    await addDrafts(3, { ownerUserId: user.id, apiKeyId: summary.id, status: "COMMITTED", createdAt: old, committedAt: old });
    await addDrafts(4, { ownerUserId: user.id, apiKeyId: summary.id, status: "OPEN" });
    await addDrafts(1, { ownerUserId: user.id, apiKeyId: summary.id, status: "COMMITTED", createdAt: old, committedAt: new Date() });
    await expect(quota.assertStoreQuota(caller)).resolves.toBeUndefined();

    await addDrafts(1, { ownerUserId: user.id, apiKeyId: summary.id, status: "COMMITTED", committedAt: new Date() });
    const err = await rejection(quota.assertStoreQuota(caller));
    expect(err.code).toBe("quota_exceeded");
    expect(err.status).toBe(429);
    expect(err.message).toContain("2 demo stores");
  });

  it("fails closed for a revoked key", async () => {
    const user = await makeUser("SALES");
    const { summary } = await keys.createApiKey(user, "gone");
    await keys.revokeApiKey(user, summary.id);
    const caller = { userId: user.id, apiKeyId: summary.id, scopes: [SCOPE], channel: "mcp" as const };
    expect((await rejection(quota.assertDraftQuota(caller))).code).toBe("unauthorized");
    expect((await rejection(quota.assertStoreQuota(caller))).code).toBe("unauthorized");
  });

  // ─── Admin routes ───────────────────────────────────────────────────

  it("404s a USER (or a signed-out caller) on every key route", async () => {
    const user = await makeUser("USER");
    h.session = user;
    expect((await post({ name: "nope" })).status).toBe(404);
    expect((await collection.GET(req("/api/admin/mcp-keys"), { params: Promise.resolve({}) })).status).toBe(404);
    expect((await del("whatever")).status).toBe(404);
    expect(await prisma.mcpApiKey.count({ where: { userId: user.id } })).toBe(0);
    h.session = null;
    expect((await post({ name: "nope" })).status).toBe(404);
  });

  it("lets a SALES user make keys (raw key once, never a hash), up to 5 active", async () => {
    const user = await makeUser("SALES");
    h.session = user;
    const res = await post({ name: "  agent one  " });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data.key).toMatch(/^awzk_[A-Za-z0-9_-]{43}$/);
    expect(body.data.name).toBe("agent one");
    expect(body.data.keyPrefix).toBe(String(body.data.key).slice(0, 9));
    expect(body.data).not.toHaveProperty("keyHash");
    const row = await prisma.mcpApiKey.findUniqueOrThrow({ where: { id: String(body.data.id) } });
    expect(row.keyHash).toBe(pure.hashApiKey(String(body.data.key)));

    expect((await post({ name: "" })).status).toBe(400);
    expect((await post({ name: "x", scopes: ["admin"] })).status).toBe(400);

    for (let i = 2; i <= 5; i++) expect((await post({ name: `agent ${i}` })).status).toBe(201);
    const sixth = await post({ name: "agent 6" });
    expect(sixth.status).toBe(409);
    expect(((await sixth.json()) as { error: string }).error).toBe("quota_exceeded");

    const list = await collection.GET(req("/api/admin/mcp-keys"), { params: Promise.resolve({}) });
    const listed = (await list.json()) as { data: Record<string, unknown>[] };
    expect(listed.data).toHaveLength(5);
    for (const k of listed.data) {
      expect(k).not.toHaveProperty("keyHash");
      expect(k).not.toHaveProperty("key");
    }
  });

  it("a SALES user can't see or revoke another user's key (404); ADMIN can", async () => {
    const owner = await makeUser("SALES");
    const other = await makeUser("SALES");
    const admin = await makeUser("ADMIN");
    const { key, summary } = await keys.createApiKey(owner, "owner's");

    h.session = other;
    const otherList = (await (
      await collection.GET(req("/api/admin/mcp-keys?all=1"), { params: Promise.resolve({}) })
    ).json()) as { data: { id: string }[] };
    expect(otherList.data.map((k) => k.id)).not.toContain(summary.id);
    const denied = await del(summary.id);
    expect(denied.status).toBe(404);
    expect((await prisma.mcpApiKey.findUniqueOrThrow({ where: { id: summary.id } })).revokedAt).toBeNull();
    await expect(auth.authenticateBearer(`Bearer ${key}`)).resolves.toMatchObject({ apiKeyId: summary.id });

    h.session = admin;
    const adminList = (await (
      await collection.GET(req("/api/admin/mcp-keys?all=1"), { params: Promise.resolve({}) })
    ).json()) as { data: { id: string }[] };
    expect(adminList.data.map((k) => k.id)).toContain(summary.id);
    const ok = await del(summary.id);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ success: true });
    expect((await prisma.mcpApiKey.findUniqueOrThrow({ where: { id: summary.id } })).revokedAt).not.toBeNull();
    expect((await rejection(auth.authenticateBearer(`Bearer ${key}`))).code).toBe("unauthorized");

    // Idempotent; unknown ids are 404.
    expect((await del(summary.id)).status).toBe(200);
    expect((await del("c-does-not-exist")).status).toBe(404);
  });

  it("a SALES user revokes their own key", async () => {
    const owner = await makeUser("SALES");
    const { summary } = await keys.createApiKey(owner, "mine");
    h.session = owner;
    expect((await del(summary.id)).status).toBe(200);
    expect((await prisma.mcpApiKey.findUniqueOrThrow({ where: { id: summary.id } })).revokedAt).not.toBeNull();
  });
});
