/**
 * Store-builder API keys, the database half (admin screen /admin/mcp-keys and its API).
 *
 * - A platform SALES+ user makes keys for themselves (at most MAX_ACTIVE_KEYS_PER_USER active).
 *   The key's owner is the tenant: everything the key builds belongs to them.
 * - Everyone lists and revokes their own keys; ADMIN+ can list and revoke anyone's. Anything
 *   outside that is the same 404 as an unknown id.
 * - The raw key leaves this module once, from createApiKey. Hashes never leave it.
 * - OAuth connections (kind OAUTH: claude.ai, ChatGPT; lib/store-builder/oauth/) are rows of the same
 *   table: they are listed and revoked here too, but made only on the consent screen and don't count
 *   toward the key cap.
 */
import type { UserRole } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import {
  API_KEY_NAME_MAX,
  apiKeyDisplayPrefix,
  generateApiKey,
  hashApiKey,
  MAX_ACTIVE_KEYS_PER_USER,
  roleCanHoldApiKeys,
  roleCanManageAllApiKeys,
} from "@/lib/store-builder/api-keys";
import { StoreBuilderError } from "@/lib/store-builder/errors";
import { SCOPE_DEMO_STORE_CREATE } from "@/lib/store-builder/types";

export type ApiKeyViewer = { id: string; role: UserRole };

export type ApiKeySummary = {
  id: string;
  kind: "API_KEY" | "OAUTH";
  name: string;
  keyPrefix: string;
  scopes: string[];
  status: "active" | "revoked";
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  dailyDraftCap: number | null;
  dailyStoreCap: number | null;
  owner: { id: string; name: string | null; email: string };
};

/** Every scope a key may carry today. */
export const API_KEY_SCOPES = [SCOPE_DEMO_STORE_CREATE] as const;

const summarySelect = {
  id: true,
  kind: true,
  name: true,
  keyPrefix: true,
  scopes: true,
  createdAt: true,
  lastUsedAt: true,
  revokedAt: true,
  dailyDraftCap: true,
  dailyStoreCap: true,
  user: { select: { id: true, name: true, email: true } },
} as const;

type SummaryRow = {
  id: string;
  kind: "API_KEY" | "OAUTH";
  name: string;
  keyPrefix: string;
  scopes: string[];
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  dailyDraftCap: number | null;
  dailyStoreCap: number | null;
  user: { id: string; name: string | null; email: string };
};

function toSummary(row: SummaryRow): ApiKeySummary {
  const { user, ...rest } = row;
  return { ...rest, status: row.revokedAt ? "revoked" : "active", owner: user };
}

const notFound = () => new StoreBuilderError("not_found", 404, "No such API key.");

export async function createApiKey(
  user: ApiKeyViewer,
  name: string,
  opts: { dailyDraftCap?: number | null; dailyStoreCap?: number | null } = {},
): Promise<{ key: string; summary: ApiKeySummary }> {
  if (!roleCanHoldApiKeys(user.role)) throw notFound();
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > API_KEY_NAME_MAX) {
    throw new StoreBuilderError("invalid_input", 400, `Give the key a name of 1 to ${API_KEY_NAME_MAX} characters.`);
  }

  const key = generateApiKey();
  const row = await prisma.$transaction(async (tx) => {
    // Serialise key creation per user so two requests can't both pass the cap.
    await tx.$queryRaw`SELECT id FROM "users" WHERE id = ${user.id} FOR UPDATE`;
    const active = await tx.mcpApiKey.count({ where: { userId: user.id, kind: "API_KEY", revokedAt: null } });
    if (active >= MAX_ACTIVE_KEYS_PER_USER) {
      throw new StoreBuilderError(
        "quota_exceeded",
        409,
        `You already have ${MAX_ACTIVE_KEYS_PER_USER} active keys. Revoke one you no longer use first.`,
      );
    }
    return tx.mcpApiKey.create({
      data: {
        userId: user.id,
        name: trimmed,
        keyHash: hashApiKey(key),
        keyPrefix: apiKeyDisplayPrefix(key),
        scopes: [...API_KEY_SCOPES],
        dailyDraftCap: opts.dailyDraftCap ?? null,
        dailyStoreCap: opts.dailyStoreCap ?? null,
      },
      select: summarySelect,
    });
  });
  return { key, summary: toSummary(row) };
}

/** The viewer's own keys; with `all` and ADMIN+, everyone's. Active first, newest first. */
export async function listApiKeys(viewer: ApiKeyViewer, opts: { all?: boolean } = {}): Promise<ApiKeySummary[]> {
  if (!roleCanHoldApiKeys(viewer.role)) return [];
  const everyone = Boolean(opts.all) && roleCanManageAllApiKeys(viewer.role);
  const rows = await prisma.mcpApiKey.findMany({
    where: everyone ? {} : { userId: viewer.id },
    select: summarySelect,
    orderBy: [{ createdAt: "desc" }],
    take: 500,
  });
  return rows.map(toSummary).sort((a, b) => Number(a.status === "revoked") - Number(b.status === "revoked"));
}

/** Revokes at once (the next call with it is refused). Idempotent; outside the viewer's reach → 404. */
export async function revokeApiKey(viewer: ApiKeyViewer, keyId: string, now: Date = new Date()): Promise<ApiKeySummary> {
  if (!roleCanHoldApiKeys(viewer.role) || !keyId || keyId.length > 64) throw notFound();
  const scope = roleCanManageAllApiKeys(viewer.role) ? { id: keyId } : { id: keyId, userId: viewer.id };
  await prisma.mcpApiKey.updateMany({ where: { ...scope, revokedAt: null }, data: { revokedAt: now } });
  const row = await prisma.mcpApiKey.findFirst({ where: scope, select: summarySelect });
  if (!row) throw notFound();
  return toSummary(row);
}

/** StoreBuilderError → the repo's JSON error shape, for admin routes (adminRoute doesn't map it). */
export function storeBuilderErrorResponse(err: unknown): Response | null {
  if (!(err instanceof StoreBuilderError)) return null;
  return Response.json({ error: err.code, message: err.message }, { status: err.status });
}
