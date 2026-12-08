/**
 * Store-builder MCP OAuth token store — DB integration test. Runs only with DROPS_DB_TEST=1
 * against a THROWAWAY Postgres (never production); recipe in lib/__tests__/drops.db.test.ts.
 * The full browser flow (consent, rotation, reuse, revoke) is e2e/mcp-oauth.spec.ts; this file
 * covers what needs a clock or many rows: expiry on read, the connection cap, role demotion,
 * the resource audience and the retention sweep.
 */
import { createHash, randomBytes } from "node:crypto";

import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const ENABLED = process.env.DROPS_DB_TEST === "1";

vi.hoisted(() => {
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
});

const TAG = randomBytes(4).toString("hex");
const RESOURCE = "http://localhost:3000/api/mcp";

describe.skipIf(!ENABLED)("store-builder MCP OAuth — DB integration", () => {
  let prisma: PrismaClient;
  let tokens: typeof import("@/lib/store-builder/oauth/tokens-server");
  let clients: typeof import("@/lib/store-builder/oauth/clients-server");
  let auth: typeof import("@/lib/store-builder/auth-server");
  let cimd: typeof import("@/lib/store-builder/oauth/cimd-server");

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("store-builder-oauth.db.test refuses to run against a non-local DATABASE_URL");
    }
    process.env.AUTH_SECRET ??= "db-test-auth-secret";
    // The issuer (and so the resource) comes from env; pin it for this file.
    delete process.env.CANONICAL_HOST;
    process.env.AUTH_URL = "http://localhost:3000";
    ({ prisma } = await import("@/lib/prisma"));
    tokens = await import("@/lib/store-builder/oauth/tokens-server");
    clients = await import("@/lib/store-builder/oauth/clients-server");
    auth = await import("@/lib/store-builder/auth-server");
    cimd = await import("@/lib/store-builder/oauth/cimd-server");
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.user.deleteMany({ where: { email: { endsWith: `@sb-oauth-${TAG}.test` } } });
    await prisma.oAuthClient.deleteMany({ where: { name: { startsWith: `db-${TAG}` } } });
    await prisma.$disconnect();
  });

  async function salesUser(label: string) {
    return prisma.user.create({ data: { email: `${label}@sb-oauth-${TAG}.test`, role: "SALES" }, select: { id: true } });
  }

  async function newClient(suffix = "") {
    const reg = await clients.registerClient({ client_name: `db-${TAG}${suffix}`, redirect_uris: ["http://127.0.0.1:9/cb"] });
    return (await clients.findClient(reg.client_id))!;
  }

  async function connect(userId: string, client: Awaited<ReturnType<typeof newClient>>, now = new Date()) {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const code = await tokens.grantConsent(
      { id: userId },
      client,
      { clientId: client.clientId, redirectUri: "http://127.0.0.1:9/cb", codeChallenge: challenge, state: "s", scopes: ["demo_store:create"], resource: RESOURCE },
      now,
    );
    return { code, verifier };
  }

  it("an access token works until it expires, and only for the MCP resource", async () => {
    const user = await salesUser("expiry");
    const client = await newClient();
    const t0 = new Date();
    const { code, verifier } = await connect(user.id, client, t0);
    const pair = await tokens.exchangeCode(
      { code, codeVerifier: verifier, redirectUri: "http://127.0.0.1:9/cb", clientId: client.clientId, resource: RESOURCE },
      t0,
    );

    const caller = await auth.authenticateBearer(`Bearer ${pair.access_token}`, { now: t0 });
    expect(caller).toMatchObject({ userId: user.id, scopes: ["demo_store:create"], channel: "mcp" });
    expect(await tokens.verifyAccessToken(pair.access_token, "http://localhost:3000/api/other", t0)).toBeNull();

    const later = new Date(t0.getTime() + 61 * 60_000);
    await expect(auth.authenticateBearer(`Bearer ${pair.access_token}`, { now: later })).rejects.toMatchObject({
      code: "unauthorized",
      details: { tokenSent: true },
    });
  });

  it("a code expires after 60 s", async () => {
    const user = await salesUser("code-expiry");
    const client = await newClient();
    const t0 = new Date();
    const { code, verifier } = await connect(user.id, client, t0);
    await expect(
      tokens.exchangeCode(
        { code, codeVerifier: verifier, redirectUri: "http://127.0.0.1:9/cb", clientId: client.clientId },
        new Date(t0.getTime() + 61_000),
      ),
    ).rejects.toMatchObject({ error: "invalid_grant" });
  });

  it("demoting the owner below SALES kills the token on the next call", async () => {
    const user = await salesUser("demote");
    const client = await newClient();
    const { code, verifier } = await connect(user.id, client);
    const pair = await tokens.exchangeCode({ code, codeVerifier: verifier, redirectUri: "http://127.0.0.1:9/cb", clientId: client.clientId });
    await expect(auth.authenticateBearer(`Bearer ${pair.access_token}`)).resolves.toMatchObject({ userId: user.id });
    await prisma.user.update({ where: { id: user.id }, data: { role: "USER" } });
    await expect(auth.authenticateBearer(`Bearer ${pair.access_token}`)).rejects.toMatchObject({ code: "unauthorized" });
    await expect(
      tokens.refreshTokens({ refreshToken: pair.refresh_token, clientId: client.clientId }),
    ).rejects.toMatchObject({ error: "invalid_grant" });
  });

  it("caps live connections per user; reconnecting the same client doesn't count twice", async () => {
    const user = await salesUser("cap");
    const first = await newClient("-cap0");
    await connect(user.id, first);
    await connect(user.id, first);
    for (let i = 1; i < 10; i++) await connect(user.id, await newClient(`-cap${i}`));
    expect(await prisma.mcpApiKey.count({ where: { userId: user.id, kind: "OAUTH", revokedAt: null } })).toBe(10);
    await expect(connect(user.id, await newClient("-cap10"))).rejects.toBeInstanceOf(tokens.OAuthConsentError);
    // An API key cap is separate: OAuth rows don't count toward it.
    const keys = await import("@/lib/store-builder/api-keys-server");
    await expect(keys.createApiKey({ id: user.id, role: "SALES" }, "still fine")).resolves.toMatchObject({ summary: { kind: "API_KEY" } });
  });

  it("retention deletes expired codes and tokens, and clients never used", async () => {
    const user = await salesUser("retention");
    const client = await newClient("-ret");
    const { code, verifier } = await connect(user.id, client);
    await tokens.exchangeCode({ code, codeVerifier: verifier, redirectUri: "http://127.0.0.1:9/cb", clientId: client.clientId });
    const unused = await newClient("-unused");

    const far = new Date(Date.now() + 40 * 24 * 60 * 60_000);
    await tokens.runOAuthRetention(far, 30 * 24 * 60 * 60_000);
    const conn = await prisma.mcpApiKey.findFirstOrThrow({ where: { userId: user.id }, select: { id: true } });
    expect(await prisma.oAuthToken.count({ where: { connectionId: conn.id } })).toBe(0);
    expect(await prisma.oAuthAuthorizationCode.count({ where: { clientRowId: client.id } })).toBe(0);
    expect(await prisma.oAuthClient.findUnique({ where: { id: unused.id } })).toBeNull();
    // Used, with a connection: kept.
    expect(await prisma.oAuthClient.findUnique({ where: { id: client.id } })).not.toBeNull();
  });

  describe("CIMD clients (resolveClient)", () => {
    const ID = `https://chatgpt.com/oauth/${TAG}/client.json`;
    const doc = (name: string) =>
      JSON.stringify({
        client_id: ID,
        client_name: name,
        redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
        token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
        jwks_uri: "https://chatgpt.com/oauth/jwks.json",
      });
    function deps(state: { calls: number; status?: number; body: string; cacheControl?: string }) {
      return {
        resolve: async () => [{ address: "104.18.32.47", family: 4 }],
        httpGet: async () => {
          state.calls++;
          return {
            status: state.status ?? 200,
            headers: state.cacheControl ? { "cache-control": state.cacheControl } : {},
            body: (async function* () {
              yield new TextEncoder().encode(state.body);
            })(),
            abort: () => {},
          };
        },
      };
    }

    it("fetches once, serves the row until it expires, then fetches again", async () => {
      const state = { calls: 0, body: doc(`db-${TAG}-cimd`), cacheControl: "max-age=600" };
      const t0 = new Date();
      const first = await cimd.resolveClient(ID, { now: t0, deps: deps(state) });
      expect(first).toMatchObject({ kind: "ok", client: { clientId: ID, name: `db-${TAG}-cimd` } });
      expect(state.calls).toBe(1);
      const row = await prisma.oAuthClient.findUniqueOrThrow({ where: { clientId: ID }, select: { registration: true, metadataExpiresAt: true } });
      expect(row.registration).toBe("CIMD");
      expect(row.metadataExpiresAt!.getTime()).toBe(t0.getTime() + 600_000);

      await cimd.resolveClient(ID, { now: new Date(t0.getTime() + 300_000), deps: deps(state) });
      expect(state.calls).toBe(1);

      state.body = doc(`db-${TAG}-cimd-renamed`);
      const later = await cimd.resolveClient(ID, { now: new Date(t0.getTime() + 601_000), deps: deps(state) });
      expect(state.calls).toBe(2);
      expect(later.kind === "ok" && later.client.name).toBe(`db-${TAG}-cimd-renamed`);
      expect(later.kind === "ok" && first.kind === "ok" && later.client.id).toBe(first.kind === "ok" ? first.client.id : "");
    });

    it("never caches a failure, and a bad document is unavailable", async () => {
      const id = `https://chatgpt.com/oauth/${TAG}-down/client.json`;
      const state = { calls: 0, status: 503, body: "" };
      expect(await cimd.resolveClient(id, { deps: deps(state) })).toEqual({ kind: "unavailable" });
      expect(await cimd.resolveClient(id, { deps: deps(state) })).toEqual({ kind: "unavailable" });
      expect(state.calls).toBe(2);
      expect(await prisma.oAuthClient.findUnique({ where: { clientId: id } })).toBeNull();

      const wrongId = { calls: 0, body: doc(`db-${TAG}-x`) }; // its client_id is ID, not id
      expect(await cimd.resolveClient(id, { deps: deps(wrongId) })).toEqual({ kind: "unavailable" });
    });

    it("an off-allowlist URL is unknown without a fetch; a DCR id still resolves", async () => {
      const state = { calls: 0, body: "{}" };
      expect(await cimd.resolveClient("https://evil.example/client.json", { deps: deps(state) })).toEqual({ kind: "unknown" });
      expect(state.calls).toBe(0);
      const dcr = await newClient("-dcr-resolve");
      expect(await cimd.resolveClient(dcr.clientId)).toMatchObject({ kind: "ok", client: { id: dcr.id } });
      expect(await cimd.resolveClient("awzc_nope")).toEqual({ kind: "unknown" });
    });
  });
});
