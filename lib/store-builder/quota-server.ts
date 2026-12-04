/**
 * Store-builder daily caps, per key (MCP) or per user (admin chat page, apiKeyId null),
 * over a rolling 24 h. Counted from StoreDraft rows on every call, so they fail closed:
 * a database error stops the request rather than letting it through.
 *
 * Not transactional with the insert that follows: two calls racing at the cap can both pass,
 * overshooting by at most the number of concurrent calls.
 */
import type { Prisma } from "@prisma/client";

import { formatIstDateTime } from "@/lib/datetime";
import { prisma } from "@/lib/prisma";
import { dailyDraftCap, dailyStoreCap, MAX_OPEN_DRAFTS_PER_USER } from "@/lib/store-builder/constants";
import { StoreBuilderError } from "@/lib/store-builder/errors";
import type { Caller } from "@/lib/store-builder/types";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The per-key caps; a key that is gone or not the caller's fails closed. */
async function keyCaps(caller: Caller): Promise<{ dailyDraftCap: number | null; dailyStoreCap: number | null } | null> {
  if (!caller.apiKeyId) return null;
  const key = await prisma.mcpApiKey.findFirst({
    where: { id: caller.apiKeyId, userId: caller.userId, revokedAt: null },
    select: { dailyDraftCap: true, dailyStoreCap: true },
  });
  if (!key) throw new StoreBuilderError("unauthorized", 401, "This API key is no longer valid. Make a new one.");
  return key;
}

function whoFilter(caller: Caller): Prisma.StoreDraftWhereInput {
  return caller.apiKeyId ? { apiKeyId: caller.apiKeyId } : { ownerUserId: caller.userId, apiKeyId: null };
}

function quotaError(kind: "draft" | "store", cap: number, used: number, resetsAt: Date, perKey: boolean, now: Date) {
  const what = kind === "draft" ? "drafts" : "demo stores";
  const whose = perKey ? "this API key" : "your account";
  const retryAfterSec = Math.max(1, Math.ceil((resetsAt.getTime() - now.getTime()) / 1000));
  return new StoreBuilderError(
    "quota_exceeded",
    429,
    `Daily limit reached: ${whose} can make ${cap} ${what} in any 24 hours. ` +
      `The next one is allowed from ${formatIstDateTime(resetsAt)} IST.`,
    { cap, used, resetsAt: resetsAt.toISOString(), retryAfterSec },
  );
}

/**
 * When the window has room again: the row whose ageing out brings the count below the cap
 * (the oldest one, unless the cap was lowered below today's count).
 */
async function nextSlot(
  where: Prisma.StoreDraftWhereInput,
  field: "createdAt" | "committedAt",
  used: number,
  cap: number,
  now: Date,
): Promise<Date> {
  const rows = await prisma.storeDraft.findMany({
    where,
    orderBy: { [field]: "asc" },
    skip: Math.max(0, used - cap),
    take: 1,
    select: { createdAt: true, committedAt: true },
  });
  const at = rows[0]?.[field];
  return at ? new Date(at.getTime() + DAY_MS) : new Date(now.getTime() + DAY_MS);
}

/** Before a new draft: open-draft ceiling per user, then the daily draft cap. */
export async function assertDraftQuota(caller: Caller, now: Date = new Date()): Promise<void> {
  const open = await prisma.storeDraft.count({
    where: { ownerUserId: caller.userId, status: "OPEN", expiresAt: { gt: now } },
  });
  if (open >= MAX_OPEN_DRAFTS_PER_USER) {
    throw new StoreBuilderError(
      "quota_exceeded",
      429,
      `You have ${open} open drafts (limit ${MAX_OPEN_DRAFTS_PER_USER}). Commit or discard some before starting another.`,
      { cap: MAX_OPEN_DRAFTS_PER_USER, used: open },
    );
  }

  const caps = await keyCaps(caller);
  const cap = caps?.dailyDraftCap ?? dailyDraftCap();
  const where: Prisma.StoreDraftWhereInput = {
    ...whoFilter(caller),
    createdAt: { gt: new Date(now.getTime() - DAY_MS) },
  };
  const used = await prisma.storeDraft.count({ where });
  if (used >= cap) {
    throw quotaError("draft", cap, used, await nextSlot(where, "createdAt", used, cap, now), Boolean(caller.apiKeyId), now);
  }
}

/** Before committing a draft into a demo store: the daily store cap. */
export async function assertStoreQuota(caller: Caller, now: Date = new Date()): Promise<void> {
  const caps = await keyCaps(caller);
  const cap = caps?.dailyStoreCap ?? dailyStoreCap();
  const where: Prisma.StoreDraftWhereInput = {
    ...whoFilter(caller),
    status: "COMMITTED",
    committedAt: { gt: new Date(now.getTime() - DAY_MS) },
  };
  const used = await prisma.storeDraft.count({ where });
  if (used >= cap) {
    throw quotaError("store", cap, used, await nextSlot(where, "committedAt", used, cap, now), Boolean(caller.apiKeyId), now);
  }
}
