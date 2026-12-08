import { createHash, randomBytes } from "node:crypto";

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { CAN_SET_BILLING, setPlatformRole } from "./helpers/billing-db";
import { registerVendor, signIn } from "./helpers/vendor";

/**
 * Store-builder MCP over OAuth (lib/store-builder/oauth/, docs/STORE_BUILDER_MCP_OAUTH_PLAN.md), the
 * way claude.ai walks it: anonymous POST /api/mcp → 401 naming the metadata → discovery → DCR →
 * sign in → consent → code → tokens → MCP calls → refresh rotation → revoke.
 *
 * The redirect URI is loopback (http://127.0.0.1:9/callback); the browser's request to it is
 * intercepted, so nothing listens there.
 */

const REDIRECT_URI = "http://127.0.0.1:9/callback";
const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } },
};

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

async function discover(request: APIRequestContext) {
  const res = await request.post("/api/mcp", { data: INITIALIZE, headers: MCP_HEADERS });
  expect(res.status()).toBe(401);
  const challenge = res.headers()["www-authenticate"] ?? "";
  const m = /resource_metadata="([^"]+)"/.exec(challenge);
  expect(m, challenge).not.toBeNull();
  expect(challenge).toContain('scope="demo_store:create"');
  expect(challenge).not.toContain("invalid_token");

  // The issuer comes from env and may name another port than this run's server: read the paths.
  const prmRes = await request.get(new URL(m![1]).pathname);
  expect(prmRes.status()).toBe(200);
  expect(prmRes.headers()["set-cookie"]).toBeUndefined();
  const prm = (await prmRes.json()) as { resource: string; authorization_servers: string[] };
  expect(prm.resource).toMatch(/\/api\/mcp$/);

  const asRes = await request.get("/.well-known/oauth-authorization-server");
  expect(asRes.status()).toBe(200);
  const as = (await asRes.json()) as { issuer: string; code_challenge_methods_supported: string[] };
  expect(as.issuer).toBe(prm.authorization_servers[0]);
  expect(as.code_challenge_methods_supported).toEqual(["S256"]);
  return { resource: prm.resource, issuer: as.issuer };
}

async function register(request: APIRequestContext, name = "E2E Assistant"): Promise<string> {
  const res = await request.post("/api/oauth/register", {
    data: { client_name: name, redirect_uris: [REDIRECT_URI], grant_types: ["authorization_code", "refresh_token"] },
  });
  expect(res.status()).toBe(201);
  const body = (await res.json()) as { client_id: string; token_endpoint_auth_method: string };
  expect(body.token_endpoint_auth_method).toBe("none");
  return body.client_id;
}

function authorizePath(clientId: string, challenge: string, resource: string, state: string): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    scope: "demo_store:create",
    resource,
  });
  return `/oauth/authorize?${q.toString()}`;
}

/** Press Allow and return the redirect the browser was sent to. */
async function allow(page: Page): Promise<URL> {
  await page.route("http://127.0.0.1:9/**", (route) => route.fulfill({ status: 200, body: "ok" }));
  const callback = page.waitForRequest((r) => r.url().startsWith(REDIRECT_URI));
  await page.getByRole("button", { name: "Allow" }).click();
  return new URL((await callback).url());
}

function tokenForm(request: APIRequestContext, form: Record<string, string>) {
  return request.post("/api/oauth/token", { form });
}

type Tokens = { access_token: string; refresh_token: string; token_type: string; expires_in: number };

test.describe("store-builder MCP OAuth", () => {
  test("anonymous discovery, and DCR refuses a redirect off the allowlist", async ({ request }) => {
    await discover(request);
    const bad = await request.post("/api/oauth/register", {
      data: { client_name: "Claude", redirect_uris: ["https://evil.example/callback"] },
    });
    expect(bad.status()).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe("invalid_redirect_uri");
  });

  test("an unknown client gets an error page, never a redirect", async ({ page }) => {
    const res = await page.goto(authorizePath("awzc_" + "x".repeat(43), "a".repeat(43), "http://localhost/api/mcp", "s"));
    expect(res?.status()).toBe(200);
    expect(new URL(page.url()).pathname).toBe("/oauth/authorize");
    await expect(page.getByRole("heading", { name: /isn’t valid/ })).toBeVisible();
  });

  test("CIMD: advertised; a metadata URL off the allowlist is an error page, never fetched", async ({ page, request }) => {
    const as = (await (await request.get("/.well-known/oauth-authorization-server")).json()) as Record<string, unknown>;
    expect(as.client_id_metadata_document_supported).toBe(true);
    expect(as.token_endpoint_auth_methods_supported).toEqual(["none"]);

    const res = await page.goto(authorizePath("https://evil.example/oauth/client.json", "a".repeat(43), "http://localhost/api/mcp", "s"));
    expect(res?.status()).toBe(200);
    expect(new URL(page.url()).pathname).toBe("/oauth/authorize");
    await expect(page.getByRole("heading", { name: /isn’t valid/ })).toBeVisible();
  });

  test("the token endpoint refuses a client that authenticates (public clients only)", async ({ request }) => {
    const res = await tokenForm(request, {
      grant_type: "authorization_code",
      code: "awzg_x",
      client_id: "https://chatgpt.com/oauth/client.json",
      client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      client_assertion: "eyJ.x.y",
    });
    expect(res.status()).toBe(401);
    expect(((await res.json()) as { error: string }).error).toBe("invalid_client");
  });

  test("signed out, the authorize request survives the trip through sign-in", async ({ page, request }) => {
    const { resource } = await discover(request);
    const clientId = await register(request);
    await page.goto(authorizePath(clientId, pkce().challenge, resource, "keep-me"));
    await page.waitForURL(/\/sign-in/);
    const callbackUrl = new URL(page.url()).searchParams.get("callbackUrl") ?? "";
    expect(callbackUrl.startsWith("/oauth/authorize?")).toBe(true);
    expect(new URLSearchParams(callbackUrl.split("?")[1]).get("state")).toBe("keep-me");
  });

  test.describe("with a SALES user", () => {
    test.skip(!CAN_SET_BILLING, "needs a local throwaway database to set a platform role");

    test("consent → tokens → MCP → refresh rotation → revoke", async ({ page, request }) => {
      const { resource, issuer } = await discover(request);
      const clientId = await register(request);
      const { verifier, challenge } = pkce();

      const creds = await registerVendor(request, "mcp-oauth-sales");
      await setPlatformRole(creds.email, "SALES");
      await signIn(page, creds, authorizePath(clientId, challenge, resource, "st-1"), { finishSetup: false });
      await expect(page.getByRole("heading", { name: /Connect “E2E Assistant”/ })).toBeVisible();
      await expect(page.getByText("127.0.0.1:9")).toBeVisible();

      const back = await allow(page);
      expect(back.searchParams.get("state")).toBe("st-1");
      expect(back.searchParams.get("iss")).toBe(issuer);
      const code = back.searchParams.get("code") ?? "";
      expect(code).toMatch(/^awzg_/);

      // A wrong verifier fails without spending the code.
      const wrong = await tokenForm(request, {
        grant_type: "authorization_code",
        code,
        code_verifier: pkce().verifier,
        redirect_uri: REDIRECT_URI,
        client_id: clientId,
        resource,
      });
      expect(wrong.status()).toBe(400);
      expect(((await wrong.json()) as { error: string }).error).toBe("invalid_grant");

      const exchange = await tokenForm(request, {
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: REDIRECT_URI,
        client_id: clientId,
        resource,
      });
      expect(exchange.status()).toBe(200);
      expect(exchange.headers()["cache-control"]).toContain("no-store");
      const first = (await exchange.json()) as Tokens;
      expect(first.token_type).toBe("Bearer");
      expect(first.access_token).toMatch(/^awzo_/);
      expect(first.refresh_token).toMatch(/^awzr_/);

      // The MCP server takes the access token.
      const auth = (t: string) => ({ ...MCP_HEADERS, Authorization: `Bearer ${t}` });
      const init = await request.post("/api/mcp", { data: INITIALIZE, headers: auth(first.access_token) });
      expect(init.status()).toBe(200);
      const list = await request.post("/api/mcp", {
        data: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        headers: auth(first.access_token),
      });
      expect(list.status()).toBe(200);
      expect(JSON.stringify(await list.json())).toContain("create_store_draft");

      // The code works once; a replay is refused and kills what it gave.
      const replay = await tokenForm(request, {
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: REDIRECT_URI,
        client_id: clientId,
      });
      expect(((await replay.json()) as { error: string }).error).toBe("invalid_grant");
      const afterReplay = await request.post("/api/mcp", { data: INITIALIZE, headers: auth(first.access_token) });
      expect(afterReplay.status()).toBe(401);
      expect(afterReplay.headers()["www-authenticate"]).toContain('error="invalid_token"');

      // Fresh consent for the same client reuses the connection.
      const second = pkce();
      await page.goto(authorizePath(clientId, second.challenge, resource, "st-2"));
      const code2 = (await allow(page)).searchParams.get("code") ?? "";
      const tokens2 = (await (
        await tokenForm(request, {
          grant_type: "authorization_code",
          code: code2,
          code_verifier: second.verifier,
          redirect_uri: REDIRECT_URI,
          client_id: clientId,
          resource,
        })
      ).json()) as Tokens;

      // Refresh rotates; the spent refresh token, used again, revokes the family.
      const refreshed = await tokenForm(request, { grant_type: "refresh_token", refresh_token: tokens2.refresh_token, client_id: clientId, resource });
      expect(refreshed.status()).toBe(200);
      const tokens3 = (await refreshed.json()) as Tokens;
      expect(tokens3.refresh_token).not.toBe(tokens2.refresh_token);
      expect((await request.post("/api/mcp", { data: INITIALIZE, headers: auth(tokens3.access_token) })).status()).toBe(200);

      const reuse = await tokenForm(request, { grant_type: "refresh_token", refresh_token: tokens2.refresh_token, client_id: clientId });
      expect(((await reuse.json()) as { error: string }).error).toBe("invalid_grant");
      const deadFamily = await tokenForm(request, { grant_type: "refresh_token", refresh_token: tokens3.refresh_token, client_id: clientId });
      expect(((await deadFamily.json()) as { error: string }).error).toBe("invalid_grant");
      expect((await request.post("/api/mcp", { data: INITIALIZE, headers: auth(tokens3.access_token) })).status()).toBe(401);

      // Connect once more, then disconnect it in admin: the next call is refused.
      const third = pkce();
      await page.goto(authorizePath(clientId, third.challenge, resource, "st-3"));
      const code3 = (await allow(page)).searchParams.get("code") ?? "";
      const tokens4 = (await (
        await tokenForm(request, {
          grant_type: "authorization_code",
          code: code3,
          code_verifier: third.verifier,
          redirect_uri: REDIRECT_URI,
          client_id: clientId,
        })
      ).json()) as Tokens;
      expect((await request.post("/api/mcp", { data: INITIALIZE, headers: auth(tokens4.access_token) })).status()).toBe(200);

      const keys = (await (await page.request.get("/api/admin/mcp-keys")).json()) as {
        data: { id: string; kind: string; name: string; status: string }[];
      };
      const connections = keys.data.filter((k) => k.kind === "OAUTH");
      expect(connections).toHaveLength(1);
      expect(connections[0]).toMatchObject({ name: "E2E Assistant", status: "active" });
      expect((await page.request.delete(`/api/admin/mcp-keys/${connections[0].id}`)).status()).toBe(200);
      expect((await request.post("/api/mcp", { data: INITIALIZE, headers: auth(tokens4.access_token) })).status()).toBe(401);
      const afterRevoke = await tokenForm(request, { grant_type: "refresh_token", refresh_token: tokens4.refresh_token, client_id: clientId });
      expect(((await afterRevoke.json()) as { error: string }).error).toBe("invalid_grant");

      await page.goto("/admin/mcp-keys");
      await expect(page.getByText("Connected app").first()).toBeVisible();
    });

    test("another client can't redeem the code", async ({ page, request }) => {
      const { resource } = await discover(request);
      const clientId = await register(request);
      const otherClient = await register(request, "Other");
      const { verifier, challenge } = pkce();
      const creds = await registerVendor(request, "mcp-oauth-steal");
      await setPlatformRole(creds.email, "SALES");
      await signIn(page, creds, authorizePath(clientId, challenge, resource, "s"), { finishSetup: false });
      const code = (await allow(page)).searchParams.get("code") ?? "";
      const stolen = await tokenForm(request, {
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: REDIRECT_URI,
        client_id: otherClient,
      });
      expect(((await stolen.json()) as { error: string }).error).toBe("invalid_grant");
    });
  });

  test("a store owner without a platform role can't connect", async ({ page, request }) => {
    const { resource } = await discover(request);
    const clientId = await register(request);
    const creds = await registerVendor(request, "mcp-oauth-owner");
    await signIn(page, creds, authorizePath(clientId, pkce().challenge, resource, "s"), { finishSetup: false });
    await expect(page.getByRole("heading", { name: /can’t connect apps/ })).toBeVisible();
    const back = page.getByRole("link", { name: /Go back to 127\.0\.0\.1:9/ });
    const href = new URL((await back.getAttribute("href")) ?? "");
    expect(href.searchParams.get("error")).toBe("access_denied");
    await expect(page.getByRole("button", { name: "Allow" })).toHaveCount(0);
  });
});
