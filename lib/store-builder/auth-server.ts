/**
 * Bearer API key → Caller, for the store-builder MCP server. Rate limited per key and
 * revocation-aware: the key row and its owner's platform role are read on every call, so
 * revoking a key or demoting its owner below SALES takes effect on the next request.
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
import type { Caller } from "@/lib/store-builder/types";

/** 60 calls per key per minute (sliding window, lib/ratelimit.ts; fails open if Upstash is down). */
export const mcpApiKeyRateLimit = makeLimiter({ name: "mcp-api-key", windowMs: 60_000, max: 60 });

/** lastUsedAt is written at most this often per key. */
const LAST_USED_WRITE_MS = 60_000;

export const UNAUTHORIZED_MESSAGE =
  `Missing, invalid or revoked ${BRAND_NAME} API key. Check the key your agent sends as ` +
  `"Authorization: Bearer awzk_…", or make a new one in ${BRAND_NAME} admin under Agent API keys.`;

function unauthorized(): StoreBuilderError {
  return new StoreBuilderError("unauthorized", 401, UNAUTHORIZED_MESSAGE);
}

/** Throws StoreBuilderError("unauthorized" | "rate_limited") — same message for missing, wrong and revoked keys. */
export async function authenticateBearer(
  authorizationHeader: string | null,
  opts: { now?: Date } = {},
): Promise<Caller> {
  const token = parseBearer(authorizationHeader);
  if (!token || !looksLikeApiKey(token)) throw unauthorized();

  const row = await prisma.mcpApiKey.findUnique({
    where: { keyHash: hashApiKey(token) },
    select: { id: true, userId: true, scopes: true, revokedAt: true, lastUsedAt: true, user: { select: { role: true } } },
  });
  if (!row || row.revokedAt || !roleCanHoldApiKeys(row.user.role)) throw unauthorized();

  const limit = await mcpApiKeyRateLimit.check(row.id);
  if (!limit.ok) {
    const retryAfterSec = Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000));
    throw new StoreBuilderError(
      "rate_limited",
      429,
      `Too many calls with this API key (limit ${limit.limit} a minute). Wait ${retryAfterSec} s and try again.`,
      { retryAfterSec },
    );
  }

  const now = opts.now ?? new Date();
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
