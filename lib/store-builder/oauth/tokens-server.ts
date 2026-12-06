/**
 * OAuth codes and tokens, the database half: consent → code, code → tokens, refresh rotation,
 * revocation, and the access-token check `/api/mcp` runs on every call.
 *
 * - A connection is an `McpApiKey` row with kind OAUTH, one per (user, client). Its id is the
 *   `Caller.apiKeyId`, so drafts, approvals bound to "the key that asked" and daily caps work
 *   unchanged. Revoking the row in /admin/mcp-keys stops every token of it on the next call.
 * - Tokens are opaque and hashed; expiry is compared on read (no timers). The daily retention cron
 *   deletes what has expired (runOAuthRetention).
 * - A code works once. Using it again revokes the tokens it gave (RFC 6749 §4.1.2). A refresh token
 *   works once; presenting a spent one revokes its whole family (OAuth 2.1 §4.3.1).
 *
 * Never log a code, token, verifier or their hashes.
 */
import { randomUUID } from "node:crypto";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { roleCanHoldApiKeys } from "@/lib/store-builder/api-keys";
import type { ValidAuthorizeRequest } from "@/lib/store-builder/oauth/authorize";
import type { OAuthClientRecord } from "@/lib/store-builder/oauth/clients-server";
import {
  ACCESS_TOKEN_TTL_MS,
  CODE_TTL_MS,
  MAX_ACTIVE_OAUTH_CONNECTIONS_PER_USER,
  REFRESH_TOKEN_TTL_MS,
} from "@/lib/store-builder/oauth/config";
import {
  ACCESS_TOKEN_PREFIX,
  CODE_PREFIX,
  generateSecret,
  hashSecret,
  looksLike,
  REFRESH_TOKEN_PREFIX,
  verifyPkceS256,
} from "@/lib/store-builder/oauth/crypto";
import { canonicalResource } from "@/lib/store-builder/oauth/uris";

/** An RFC 6749 §5.2 error from the token endpoint. */
export class OAuthTokenError extends Error {
  constructor(
    readonly error: "invalid_request" | "invalid_grant" | "invalid_client" | "invalid_scope" | "invalid_target" | "unsupported_grant_type",
    readonly description: string,
    readonly status = 400,
  ) {
    super(description);
    this.name = "OAuthTokenError";
  }
}

export class OAuthConsentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OAuthConsentError";
  }
}

export type TokenResponse = {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
};

const grantError = (d: string) => new OAuthTokenError("invalid_grant", d);

const CONNECTION_NAME_MAX = 60;

// ─── Consent ────────────────────────────────────────────────────────

/**
 * The signed-in user approved `req` for `client`: make (or reuse) their connection for this client
 * and return a one-time code. Reconnecting keeps the connection id (so a pending store approval
 * still confirms) and revokes the connection's earlier tokens. The caller checks the user's role.
 */
export async function grantConsent(
  user: { id: string },
  client: OAuthClientRecord,
  req: ValidAuthorizeRequest,
  now: Date = new Date(),
): Promise<string> {
  const code = generateSecret(CODE_PREFIX);
  await prisma.$transaction(async (tx) => {
    // Serialise per user so two consents can't both pass the cap.
    await tx.$queryRaw`SELECT id FROM "users" WHERE id = ${user.id} FOR UPDATE`;
    const existing = await tx.mcpApiKey.findUnique({
      where: { userId_oauthClientId: { userId: user.id, oauthClientId: client.id } },
      select: { id: true, revokedAt: true },
    });
    if (!existing || existing.revokedAt) {
      const live = await tx.mcpApiKey.count({ where: { userId: user.id, kind: "OAUTH", revokedAt: null } });
      if (live >= MAX_ACTIVE_OAUTH_CONNECTIONS_PER_USER) {
        throw new OAuthConsentError(
          `You already have ${MAX_ACTIVE_OAUTH_CONNECTIONS_PER_USER} connected apps. Disconnect one under Agent API keys first.`,
        );
      }
    }
    let connectionId: string;
    if (existing) {
      connectionId = existing.id;
      await tx.mcpApiKey.update({ where: { id: existing.id }, data: { revokedAt: null } });
      await tx.oAuthToken.updateMany({ where: { connectionId, revokedAt: null }, data: { revokedAt: now } });
    } else {
      const row = await tx.mcpApiKey.create({
        data: {
          userId: user.id,
          kind: "OAUTH",
          name: client.name.slice(0, CONNECTION_NAME_MAX),
          keyHash: null,
          keyPrefix: "oauth",
          oauthClientId: client.id,
          scopes: req.scopes,
        },
        select: { id: true },
      });
      connectionId = row.id;
    }
    await tx.oAuthAuthorizationCode.create({
      data: {
        codeHash: hashSecret(code),
        clientRowId: client.id,
        connectionId,
        userId: user.id,
        redirectUri: req.redirectUri,
        codeChallenge: req.codeChallenge,
        resource: req.resource,
        scopes: req.scopes,
        expiresAt: new Date(now.getTime() + CODE_TTL_MS),
      },
    });
  });
  return code;
}

// ─── Token endpoint ─────────────────────────────────────────────────

async function issuePair(
  tx: Prisma.TransactionClient,
  input: { connectionId: string; familyId: string; resource: string; scopes: string[] },
  now: Date,
): Promise<TokenResponse> {
  const access = generateSecret(ACCESS_TOKEN_PREFIX);
  const refresh = generateSecret(REFRESH_TOKEN_PREFIX);
  const common = { connectionId: input.connectionId, familyId: input.familyId, resource: input.resource, scopes: input.scopes };
  await tx.oAuthToken.createMany({
    data: [
      { ...common, kind: "ACCESS", tokenHash: hashSecret(access), expiresAt: new Date(now.getTime() + ACCESS_TOKEN_TTL_MS) },
      { ...common, kind: "REFRESH", tokenHash: hashSecret(refresh), expiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS) },
    ],
  });
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
    refresh_token: refresh,
    scope: input.scopes.join(" "),
  };
}

async function revokeFamily(familyId: string, now: Date): Promise<void> {
  await prisma.oAuthToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: now } });
}

function checkResource(sent: string | undefined, bound: string): void {
  if (sent === undefined || sent === "") return;
  if (canonicalResource(sent) !== bound) throw new OAuthTokenError("invalid_target", "resource does not match the authorization.");
}

/** grant_type=authorization_code */
export async function exchangeCode(
  input: { code?: string; codeVerifier?: string; redirectUri?: string; clientId?: string; resource?: string },
  now: Date = new Date(),
): Promise<TokenResponse> {
  if (!input.code || !input.codeVerifier || !input.clientId || !input.redirectUri) {
    throw new OAuthTokenError("invalid_request", "code, code_verifier, redirect_uri and client_id are required.");
  }
  if (!looksLike(CODE_PREFIX, input.code)) throw grantError("Unknown or expired code.");

  const row = await prisma.oAuthAuthorizationCode.findUnique({
    where: { codeHash: hashSecret(input.code) },
    select: {
      id: true,
      connectionId: true,
      redirectUri: true,
      codeChallenge: true,
      resource: true,
      scopes: true,
      expiresAt: true,
      usedAt: true,
      familyId: true,
      client: { select: { id: true, clientId: true } },
    },
  });
  if (!row || row.client.clientId !== input.clientId) throw grantError("Unknown or expired code.");
  if (row.usedAt) {
    if (row.familyId) await revokeFamily(row.familyId, now);
    throw grantError("This code was already used.");
  }
  if (row.expiresAt <= now) throw grantError("Unknown or expired code.");
  if (row.redirectUri !== input.redirectUri) throw grantError("redirect_uri does not match the authorization request.");
  if (!verifyPkceS256(input.codeVerifier, row.codeChallenge)) throw grantError("code_verifier does not match the code_challenge.");
  checkResource(input.resource, row.resource);

  const familyId = randomUUID();
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.oAuthAuthorizationCode.updateMany({
      where: { id: row.id, usedAt: null },
      data: { usedAt: now, familyId },
    });
    if (claimed.count !== 1) throw grantError("This code was already used.");

    const connection = await tx.mcpApiKey.findUnique({
      where: { id: row.connectionId },
      select: { revokedAt: true, kind: true, user: { select: { role: true } } },
    });
    if (!connection || connection.kind !== "OAUTH" || connection.revokedAt || !roleCanHoldApiKeys(connection.user.role)) {
      throw grantError("This connection was revoked.");
    }
    await tx.oAuthClient.update({ where: { id: row.client.id }, data: { lastUsedAt: now } });
    return issuePair(tx, { connectionId: row.connectionId, familyId, resource: row.resource, scopes: row.scopes }, now);
  });
}

/** grant_type=refresh_token. Rotates: the old refresh token dies in the response that returns the new one. */
export async function refreshTokens(
  input: { refreshToken?: string; clientId?: string; resource?: string; scope?: string },
  now: Date = new Date(),
): Promise<TokenResponse> {
  if (!input.refreshToken || !input.clientId) {
    throw new OAuthTokenError("invalid_request", "refresh_token and client_id are required.");
  }
  if (!looksLike(REFRESH_TOKEN_PREFIX, input.refreshToken)) throw grantError("Unknown or expired refresh token.");

  const row = await prisma.oAuthToken.findUnique({
    where: { tokenHash: hashSecret(input.refreshToken) },
    select: {
      id: true,
      kind: true,
      familyId: true,
      connectionId: true,
      resource: true,
      scopes: true,
      expiresAt: true,
      usedAt: true,
      revokedAt: true,
      connection: {
        select: { revokedAt: true, kind: true, oauthClient: { select: { clientId: true } }, user: { select: { role: true } } },
      },
    },
  });
  if (!row || row.kind !== "REFRESH" || row.connection.oauthClient?.clientId !== input.clientId) {
    throw grantError("Unknown or expired refresh token.");
  }
  if (row.usedAt) {
    await revokeFamily(row.familyId, now);
    throw grantError("This refresh token was already used. Sign in again.");
  }
  if (row.revokedAt || row.expiresAt <= now) throw grantError("Unknown or expired refresh token.");
  if (row.connection.kind !== "OAUTH" || row.connection.revokedAt || !roleCanHoldApiKeys(row.connection.user.role)) {
    throw grantError("This connection was revoked.");
  }
  checkResource(input.resource, row.resource);

  let scopes = row.scopes;
  if (input.scope) {
    const asked = input.scope.split(" ").filter((s) => s.length > 0);
    if (asked.some((s) => !row.scopes.includes(s))) throw new OAuthTokenError("invalid_scope", "Scope wider than the grant.");
    scopes = [...new Set(asked)];
  }

  const result = await prisma.$transaction(async (tx) => {
    const claimed = await tx.oAuthToken.updateMany({
      where: { id: row.id, usedAt: null, revokedAt: null },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) return null;
    return issuePair(tx, { connectionId: row.connectionId, familyId: row.familyId, resource: row.resource, scopes }, now);
  });
  if (!result) {
    // Lost a race with another use of the same refresh token: treat as reuse.
    await revokeFamily(row.familyId, now);
    throw grantError("This refresh token was already used. Sign in again.");
  }
  return result;
}

/** RFC 7009: revokes the token's whole family. Unknown tokens and other clients' tokens are ignored (the endpoint always answers 200). */
export async function revokeToken(input: { token?: string; clientId?: string }, now: Date = new Date()): Promise<void> {
  const token = input.token ?? "";
  if (!looksLike(ACCESS_TOKEN_PREFIX, token) && !looksLike(REFRESH_TOKEN_PREFIX, token)) return;
  const row = await prisma.oAuthToken.findUnique({
    where: { tokenHash: hashSecret(token) },
    select: { familyId: true, connection: { select: { oauthClient: { select: { clientId: true } } } } },
  });
  if (!row) return;
  if (input.clientId && row.connection.oauthClient?.clientId !== input.clientId) return;
  await revokeFamily(row.familyId, now);
}

// ─── Resource server (/api/mcp) ─────────────────────────────────────

export type AccessTokenGrant = {
  connectionId: string;
  userId: string;
  scopes: string[];
  lastUsedAt: Date | null;
};

/**
 * The connection behind a live access token for `resource`, or null (unknown, expired, revoked,
 * connection revoked, owner below SALES, or a token minted for another resource).
 */
export async function verifyAccessToken(token: string, resource: string, now: Date = new Date()): Promise<AccessTokenGrant | null> {
  if (!looksLike(ACCESS_TOKEN_PREFIX, token)) return null;
  const row = await prisma.oAuthToken.findUnique({
    where: { tokenHash: hashSecret(token) },
    select: {
      kind: true,
      resource: true,
      scopes: true,
      expiresAt: true,
      revokedAt: true,
      connection: {
        select: { id: true, userId: true, kind: true, scopes: true, revokedAt: true, lastUsedAt: true, user: { select: { role: true } } },
      },
    },
  });
  if (!row || row.kind !== "ACCESS" || row.revokedAt || row.expiresAt <= now) return null;
  const c = row.connection;
  if (c.kind !== "OAUTH" || c.revokedAt || !roleCanHoldApiKeys(c.user.role)) return null;
  if (row.resource !== canonicalResource(resource)) return null;
  return {
    connectionId: c.id,
    userId: c.userId,
    scopes: row.scopes.filter((s) => c.scopes.includes(s)),
    lastUsedAt: c.lastUsedAt,
  };
}

// ─── Retention ──────────────────────────────────────────────────────

/** Expired codes and tokens, and DCR clients never used within UNUSED_CLIENT_TTL_MS. Daily cron. */
export async function runOAuthRetention(now: Date, unusedClientTtlMs: number): Promise<number> {
  const codes = await prisma.oAuthAuthorizationCode.deleteMany({ where: { expiresAt: { lt: now } } });
  const tokens = await prisma.oAuthToken.deleteMany({ where: { expiresAt: { lt: now } } });
  const clients = await prisma.oAuthClient.deleteMany({
    where: { lastUsedAt: null, createdAt: { lt: new Date(now.getTime() - unusedClientTtlMs) }, connections: { none: {} } },
  });
  return codes.count + tokens.count + clients.count;
}
