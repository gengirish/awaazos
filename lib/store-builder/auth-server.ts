/**
 * Bearer credential → Caller, for the store-builder MCP server. Two kinds, told apart by prefix:
 * an API key (`awzk_`, pasted into a client config) or an OAuth access token (`awzo_`, issued to
 * claude.ai / ChatGPT after consent; lib/store-builder/oauth/). Either way the row behind it is an
 * McpApiKey, whose id becomes Caller.apiKeyId. Rate limited per key / connection and
 * revocation-aware: the row and its owner's platform role are read on every call, so revoking it
 * or demoting its owner below SALES takes effect on the next request.
 *
 * Missing, malformed, unknown and revoked keys (and keys whose owner lost access) all get
 * one identical error, so a caller learns nothing about which keys exist. Never log the
 * key, its hash or the Authorization header.
 */
import { BRAND_NAME } from "@/lib/brand";
import { prisma } from "@/lib/prisma";
import { makeLimiter } from "@/lib/ratelimit";
import { hashApiKey, looksLikeApiKey, parseBearer, roleCanHoldApiKeys } from "@/lib/store-builder/api-keys";
import { StoreBuilderError } from "@/lib/store-builder/errors";
import { mcpResourceUrl } from "@/lib/store-builder/oauth/config";
import { ACCESS_TOKEN_PREFIX, looksLike } from "@/lib/store-builder/oauth/crypto";
import { verifyAccessToken } from "@/lib/store-builder/oauth/tokens-server";
import type { Caller } from "@/lib/store-builder/types";

/** 60 calls per key per minute (sliding window, lib/ratelimit.ts; fails open if Upstash is down). */
export const mcpApiKeyRateLimit = makeLimiter({ name: "mcp-api-key", windowMs: 60_000, max: 60 });

/** lastUsedAt is written at most this often per key. */
const LAST_USED_WRITE_MS = 60_000;

export const UNAUTHORIZED_MESSAGE =
  `Missing, invalid, expired or revoked ${BRAND_NAME} credentials. Connect the app again, or check the key ` +
  `your agent sends as "Authorization: Bearer awzk_…" (make one in ${BRAND_NAME} admin under Agent API keys).`;

/** `tokenSent`: a credential was presented (the 401 header then says error="invalid_token"). */
function unauthorized(tokenSent: boolean): StoreBuilderError {
  return new StoreBuilderError("unauthorized", 401, UNAUTHORIZED_MESSAGE, { tokenSent });
}

type CredentialRow = { id: string; userId: string; scopes: string[]; lastUsedAt: Date | null };

async function apiKeyRow(token: string): Promise<CredentialRow | null> {
  const row = await prisma.mcpApiKey.findUnique({
    where: { keyHash: hashApiKey(token) },
    select: { id: true, userId: true, kind: true, scopes: true, revokedAt: true, lastUsedAt: true, user: { select: { role: true } } },
  });
  if (!row || row.kind !== "API_KEY" || row.revokedAt || !roleCanHoldApiKeys(row.user.role)) return null;
  return row;
}

async function oauthRow(token: string, now: Date): Promise<CredentialRow | null> {
  const grant = await verifyAccessToken(token, mcpResourceUrl(), now);
  if (!grant) return null;
  return { id: grant.connectionId, userId: grant.userId, scopes: grant.scopes, lastUsedAt: grant.lastUsedAt };
}

/** Throws StoreBuilderError("unauthorized" | "rate_limited") — same message for missing, wrong, expired and revoked credentials. */
export async function authenticateBearer(
  authorizationHeader: string | null,
  opts: { now?: Date } = {},
): Promise<Caller> {
  const token = parseBearer(authorizationHeader);
  if (!token) throw unauthorized(false);
  const now = opts.now ?? new Date();

  let row: CredentialRow | null = null;
  if (looksLikeApiKey(token)) row = await apiKeyRow(token);
  else if (looksLike(ACCESS_TOKEN_PREFIX, token)) row = await oauthRow(token, now);
  if (!row) throw unauthorized(true);

  const limit = await mcpApiKeyRateLimit.check(row.id);
  if (!limit.ok) {
    const retryAfterSec = Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000));
    throw new StoreBuilderError(
      "rate_limited",
      429,
      `Too many calls with this key or connection (limit ${limit.limit} a minute). Wait ${retryAfterSec} s and try again.`,
      { retryAfterSec },
    );
  }

  const staleBefore = new Date(now.getTime() - LAST_USED_WRITE_MS);
  if (!row.lastUsedAt || row.lastUsedAt < staleBefore) {
    try {
      // Conditional, so concurrent calls in the same minute don't all write.
      await prisma.mcpApiKey.updateMany({
        where: { id: row.id, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: staleBefore } }] },
        data: { lastUsedAt: now },
      });
    } catch {
      // Bookkeeping only: never fail an authenticated call over it.
    }
  }

  return { userId: row.userId, apiKeyId: row.id, scopes: [...row.scopes], channel: "mcp" };
}

/** Throws StoreBuilderError("forbidden_scope", 403) when the caller's key lacks `scope`. */
export function requireScope(caller: Caller, scope: string): void {
  if (!caller.scopes.includes(scope)) {
    throw new StoreBuilderError(
      "forbidden_scope",
      403,
      `This API key is not allowed to do "${scope}". Ask a ${BRAND_NAME} admin for a key with that scope.`,
      { scope },
    );
  }
}
