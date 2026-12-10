import { OAuthMetadataSchema, OAuthProtectedResourceMetadataSchema } from "@modelcontextprotocol/sdk/shared/auth.js";
import { describe, expect, it } from "vitest";

import { authorizationResponseUrl, checkAuthorizeRequest, type KnownClient } from "@/lib/store-builder/oauth/authorize";
import { allowedCimdHosts, allowedRedirectHosts, mcpResourceUrl, oauthIssuer, protectedResourceMetadataUrl } from "@/lib/store-builder/oauth/config";
import {
  ACCESS_TOKEN_PREFIX,
  CODE_PREFIX,
  generateSecret,
  hashSecret,
  isValidCodeChallenge,
  looksLike,
  REFRESH_TOKEN_PREFIX,
  s256Challenge,
  verifyPkceS256,
} from "@/lib/store-builder/oauth/crypto";
import { authorizationServerMetadata, protectedResourceMetadata } from "@/lib/store-builder/oauth/metadata";
import { cimdCacheLifetimeMs, cimdFetchUrl, isUrlClientId, validateCimdDocument } from "@/lib/store-builder/oauth/cimd";
import { canonicalResource, matchRedirectUri, redirectUriAllowed, resourceMatches } from "@/lib/store-builder/oauth/uris";

const ENV = { CANONICAL_HOST: "awaazdo.store", AUTH_URL: "https://old.example.app" };
const ISSUER = "https://awaazdo.store";
const RESOURCE = "https://awaazdo.store/api/mcp";

describe("issuer and resource", () => {
  it("come from env (canonical host first), never a request", () => {
    expect(oauthIssuer(ENV)).toBe(ISSUER);
    expect(mcpResourceUrl(ENV)).toBe(RESOURCE);
    expect(protectedResourceMetadataUrl(ENV)).toBe("https://awaazdo.store/.well-known/oauth-protected-resource/api/mcp");
    expect(oauthIssuer({ AUTH_URL: "http://localhost:3100/" })).toBe("http://localhost:3100");
  });
});

describe("PKCE S256", () => {
  // RFC 7636 appendix B.
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

  it("matches the RFC 7636 test vector", () => {
    expect(s256Challenge(verifier)).toBe(challenge);
    expect(verifyPkceS256(verifier, challenge)).toBe(true);
  });

  it("refuses a wrong verifier, a short one, and a plain challenge", () => {
    expect(verifyPkceS256(verifier.replace("d", "e"), challenge)).toBe(false);
    expect(verifyPkceS256("short", s256Challenge("short"))).toBe(false);
    expect(verifyPkceS256(verifier, verifier)).toBe(false);
    expect(isValidCodeChallenge(challenge)).toBe(true);
    expect(isValidCodeChallenge("plain-text")).toBe(false);
  });
});

describe("secrets", () => {
  it("have their prefix, 43 base64url characters, and differ every time", () => {
    const a = generateSecret(ACCESS_TOKEN_PREFIX);
    expect(looksLike(ACCESS_TOKEN_PREFIX, a)).toBe(true);
    expect(looksLike(REFRESH_TOKEN_PREFIX, a)).toBe(false);
    expect(looksLike(ACCESS_TOKEN_PREFIX, `${a}x`)).toBe(false);
    expect(generateSecret(CODE_PREFIX)).not.toBe(generateSecret(CODE_PREFIX));
    expect(hashSecret(a)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("redirect URIs", () => {
  const hosts = allowedRedirectHosts({});

  it("registration accepts the clients' callbacks and loopback only", () => {
    expect(redirectUriAllowed("https://claude.ai/api/mcp/auth_callback", hosts)).toBe(true);
    expect(redirectUriAllowed("https://chatgpt.com/connector_platform_oauth_redirect", hosts)).toBe(true);
    expect(redirectUriAllowed("http://localhost:6274/oauth/callback", hosts)).toBe(true);
    expect(redirectUriAllowed("http://127.0.0.1:33418/callback", hosts)).toBe(true);
    for (const bad of [
      "https://evil.example/callback",
      "https://claude.ai.evil.example/cb",
      "https://sub.claude.ai/cb",
      "http://claude.ai/api/mcp/auth_callback",
      "https://claude.ai:8443/cb",
      "https://claude.ai/cb#frag",
      "https://user@claude.ai/cb",
      "javascript:alert(1)",
      "http://192.168.1.5:3000/cb",
      "not a url",
    ]) {
      expect(redirectUriAllowed(bad, hosts), bad).toBe(false);
    }
  });

  it("MCP_OAUTH_REDIRECT_HOSTS replaces the default list", () => {
    expect(allowedRedirectHosts({ MCP_OAUTH_REDIRECT_HOSTS: " Claude.ai , " })).toEqual(new Set(["claude.ai"]));
  });

  it("matches exactly; a loopback URI may change port only", () => {
    const reg = ["https://claude.ai/api/mcp/auth_callback", "http://127.0.0.1:5000/callback"];
    expect(matchRedirectUri(reg, "https://claude.ai/api/mcp/auth_callback")).toBe("https://claude.ai/api/mcp/auth_callback");
    expect(matchRedirectUri(reg, "https://claude.ai/api/mcp/auth_callback/")).toBeNull();
    expect(matchRedirectUri(reg, "https://Claude.ai/api/mcp/auth_callback")).toBeNull();
    expect(matchRedirectUri(reg, "http://127.0.0.1:61234/callback")).toBe("http://127.0.0.1:61234/callback");
    expect(matchRedirectUri(reg, "http://127.0.0.1:61234/other")).toBeNull();
    expect(matchRedirectUri(reg, "http://localhost:5000/callback")).toBeNull();
  });
});

describe("resource (RFC 8707)", () => {
  it("canonicalises scheme, host and trailing slash", () => {
    expect(canonicalResource("HTTPS://AwaazDo.Store/api/mcp/")).toBe(RESOURCE);
    expect(resourceMatches("https://awaazdo.store/api/mcp", RESOURCE)).toBe(true);
    expect(resourceMatches("https://awaazdo.store/api/other", RESOURCE)).toBe(false);
    expect(resourceMatches("https://evil.example/api/mcp", RESOURCE)).toBe(false);
    expect(canonicalResource("ftp://awaazdo.store/api/mcp")).toBeNull();
  });
});

describe("checkAuthorizeRequest", () => {
  const client: KnownClient = { clientId: "awzc_abc", name: "Claude", redirectUris: ["https://claude.ai/api/mcp/auth_callback"] };
  const ctx = { issuer: ISSUER, resource: RESOURCE };
  const good = {
    response_type: "code",
    client_id: "awzc_abc",
    redirect_uri: "https://claude.ai/api/mcp/auth_callback",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
    state: "xyz",
    scope: "demo_store:create",
    resource: RESOURCE,
  };

  it("accepts a well-formed request", () => {
    const r = checkAuthorizeRequest(good, client, ctx);
    expect(r).toEqual({
      kind: "ok",
      request: {
        clientId: "awzc_abc",
        redirectUri: good.redirect_uri,
        codeChallenge: good.code_challenge,
        state: "xyz",
        scopes: ["demo_store:create"],
        resource: RESOURCE,
      },
    });
  });

  it("defaults scope and resource when the client sends none", () => {
    const r = checkAuthorizeRequest({ ...good, scope: undefined, resource: undefined }, client, ctx);
    expect(r.kind === "ok" && r.request.scopes).toEqual(["demo_store:create"]);
    expect(r.kind === "ok" && r.request.resource).toBe(RESOURCE);
  });

  it("never redirects for an unknown client or a redirect URI it didn't register", () => {
    expect(checkAuthorizeRequest(good, null, ctx).kind).toBe("invalid");
    expect(checkAuthorizeRequest({ ...good, client_id: "awzc_other" }, client, ctx).kind).toBe("invalid");
    expect(checkAuthorizeRequest({ ...good, redirect_uri: "https://evil.example/cb" }, client, ctx).kind).toBe("invalid");
  });

  it.each([
    [{ response_type: "token" }, "unsupported_response_type"],
    [{ code_challenge_method: "plain" }, "invalid_request"],
    [{ code_challenge_method: undefined }, "invalid_request"],
    [{ code_challenge: undefined }, "invalid_request"],
    [{ scope: "openid email" }, "invalid_scope"],
    [{ resource: "https://evil.example/api/mcp" }, "invalid_target"],
  ])("sends %o back as %s, with state and iss", (patch, error) => {
    const r = checkAuthorizeRequest({ ...good, ...patch }, client, ctx);
    expect(r.kind).toBe("redirect_error");
    const url = new URL((r as { url: string }).url);
    expect(url.origin + url.pathname).toBe(good.redirect_uri);
    expect(url.searchParams.get("error")).toBe(error);
    expect(url.searchParams.get("state")).toBe("xyz");
    expect(url.searchParams.get("iss")).toBe(ISSUER);
  });

  it("puts iss on a success response too", () => {
    const url = new URL(authorizationResponseUrl(good.redirect_uri, ISSUER, { code: "awzg_x", state: "s" }));
    expect(Object.fromEntries(url.searchParams)).toEqual({ code: "awzg_x", state: "s", iss: ISSUER });
  });
});

describe("discovery documents", () => {
  it("parse with the MCP SDK's schemas and say what claude.ai and ChatGPT look for", () => {
    const prm = OAuthProtectedResourceMetadataSchema.parse(protectedResourceMetadata(ENV));
    expect(prm.resource).toBe(RESOURCE);
    expect(prm.authorization_servers).toEqual([ISSUER]);

    const as = OAuthMetadataSchema.parse(authorizationServerMetadata(ENV));
    expect(as.issuer).toBe(ISSUER);
    expect(as.code_challenge_methods_supported).toEqual(["S256"]);
    expect(as.token_endpoint_auth_methods_supported).toEqual(["none"]);
    expect(as.registration_endpoint).toBe(`${ISSUER}/api/oauth/register`);
    expect(authorizationServerMetadata(ENV).authorization_response_iss_parameter_supported).toBe(true);
    // CIMD on, and claude.ai uses it only while "none" is a supported token endpoint auth method.
    expect(as.client_id_metadata_document_supported).toBe(true);
    expect(as.token_endpoint_auth_methods_supported).toContain("none");
    expect(as.scopes_supported).not.toContain("openid");
  });
});

describe("CIMD client ids", () => {
  const hosts = allowedCimdHosts({});

  it("accepts ChatGPT's and Claude Code's metadata URLs", () => {
    expect(cimdFetchUrl("https://chatgpt.com/oauth/client.json", hosts)?.href).toBe("https://chatgpt.com/oauth/client.json");
    expect(cimdFetchUrl("https://claude.ai/oauth/claude-code-client-metadata", hosts)).not.toBeNull();
    expect(cimdFetchUrl("https://chatgpt.com/oauth/abc123/client.json", hosts)).not.toBeNull();
    expect(isUrlClientId("awzc_abc")).toBe(false);
  });

  it("refuses anything that isn't a plain https URL on an allowlisted host", () => {
    for (const bad of [
      "http://chatgpt.com/oauth/client.json",
      "https://evil.example/client.json",
      "https://sub.chatgpt.com/client.json",
      "https://chatgpt.com.evil.example/client.json",
      "https://chatgpt.com/",
      "https://chatgpt.com",
      "https://chatgpt.com:8443/client.json",
      "https://chatgpt.com:443/client.json",
      "https://user@chatgpt.com/client.json",
      "https://chatgpt.com/a/../client.json",
      "https://chatgpt.com/a/./client.json",
      "https://chatgpt.com/client.json?x=1",
      "https://chatgpt.com/client.json#f",
      "https://ChatGPT.com/oauth/client.json",
      "https://chatgpt.com/oauth/client .json",
      `https://chatgpt.com/${"a".repeat(600)}`,
    ]) {
      expect(cimdFetchUrl(bad, hosts), bad).toBeNull();
    }
  });

  it("MCP_OAUTH_CIMD_HOSTS replaces the default list", () => {
    expect(allowedCimdHosts({ MCP_OAUTH_CIMD_HOSTS: "chatgpt.com" })).toEqual(new Set(["chatgpt.com"]));
  });
});

describe("CIMD documents", () => {
  const ID = "https://chatgpt.com/oauth/client.json";
  // The live document's fields, 2026-12-08.
  const chatgpt = {
    client_id: ID,
    client_name: "ChatGPT",
    client_uri: "https://chatgpt.com/",
    logo_uri: "https://persistent.oaistatic.com/sonic/misc/openai-logo.png",
    redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
    grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
    response_types: ["code"],
    token_endpoint_auth_method: "private_key_jwt",
    token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
    token_endpoint_auth_signing_alg: "RS256",
    jwks_uri: "https://chatgpt.com/oauth/jwks.json",
  };
  const claudeCode = {
    client_id: "https://claude.ai/oauth/claude-code-client-metadata",
    client_name: "Claude Code",
    client_uri: "https://claude.ai",
    redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };

  it("accepts ChatGPT's document as a public client (none is in its list)", () => {
    expect(validateCimdDocument(chatgpt, ID)).toEqual({
      ok: true,
      client: { name: "ChatGPT", redirectUris: ["https://chatgpt.com/connector_platform_oauth_redirect"], clientUri: "https://chatgpt.com/" },
    });
  });

  it("accepts Claude Code's, whose port-less loopback URIs match any port", () => {
    const r = validateCimdDocument(claudeCode, claudeCode.client_id);
    expect(r.ok).toBe(true);
    const uris = r.ok ? r.client.redirectUris : [];
    expect(matchRedirectUri(uris, "http://localhost:53682/callback")).toBe("http://localhost:53682/callback");
    expect(matchRedirectUri(uris, "http://localhost:53682/other")).toBeNull();
  });

  it.each([
    ["a different client_id", { client_id: "https://chatgpt.com/other.json" }],
    ["a client secret", { client_secret: "s" }],
    ["jwks and jwks_uri", { jwks: { keys: [] } }],
    ["private_key_jwt only", { token_endpoint_auth_methods_supported: ["private_key_jwt"] }],
    ["a shared-secret method", { token_endpoint_auth_methods_supported: ["none", "client_secret_basic"] }],
    ["a singular method outside the list", { token_endpoint_auth_method: "tls_client_auth" }],
    ["no authorization_code grant", { grant_types: ["refresh_token"] }],
    ["no code response type", { response_types: ["token"] }],
    ["an off-allowlist redirect", { redirect_uris: ["https://evil.example/cb"] }],
    ["no redirect URIs", { redirect_uris: [] }],
    ["too many redirect URIs", { redirect_uris: Array.from({ length: 6 }, (_, i) => `https://chatgpt.com/cb${i}`) }],
  ])("refuses a document with %s", (_label, patch) => {
    expect(validateCimdDocument({ ...chatgpt, ...patch }, ID).ok).toBe(false);
  });

  it("refuses a non-object, and assumes none when no auth method is given", () => {
    expect(validateCimdDocument([chatgpt], ID).ok).toBe(false);
    expect(validateCimdDocument("x", ID).ok).toBe(false);
    const { token_endpoint_auth_method: _a, token_endpoint_auth_methods_supported: _b, jwks_uri: _c, ...bare } = chatgpt;
    expect(validateCimdDocument(bare, ID).ok).toBe(true);
  });

  it("strips control characters from the name and falls back to the host", () => {
    const r = validateCimdDocument({ ...chatgpt, client_name: "Chat\u0007GPT" }, ID);
    expect(r.ok && r.client.name).toBe("ChatGPT");
    const n = validateCimdDocument({ ...chatgpt, client_name: undefined }, ID);
    expect(n.ok && n.client.name).toBe("chatgpt.com");
  });

  it("caches for the document's max-age, between 5 min and 24 h", () => {
    expect(cimdCacheLifetimeMs(undefined)).toBe(60 * 60_000);
    expect(cimdCacheLifetimeMs("public, max-age=600")).toBe(600_000);
    expect(cimdCacheLifetimeMs("max-age=10")).toBe(5 * 60_000);
    expect(cimdCacheLifetimeMs("max-age=9999999")).toBe(24 * 60 * 60_000);
    expect(cimdCacheLifetimeMs("no-store")).toBe(5 * 60_000);
    expect(cimdCacheLifetimeMs("private, no-cache")).toBe(5 * 60_000);
  });
});

