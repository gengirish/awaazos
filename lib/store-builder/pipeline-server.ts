/**
 * The outreach pipeline as the Store Builder `list_pipeline` tool reads it: the same Today queue,
 * follow-ups and per-store status as /admin/demo-stores and the SALES Today page, from the same
 * loader (`loadPipelineItems`) and the same derived rules (lib/demo-pipeline.ts). Read-only, computed
 * on every call (no timers, nothing cached).
 *
 * Scope: the caller's own stores (built on the admin pages or from their Store Builder drafts,
 * `demoVendorIdsBuiltBy`). An ADMIN or SUPER_ADMIN may ask for every store with scope "all"; a SALES
 * caller always gets their own, as on the admin pages.
 *
 * No contact details leave here: no phone, email or contact name (an agent's reply goes to a model).
 * `has_whatsapp_number` says whether a wa.me link can be made; the number itself stays in the admin UI.
 */
import {
  PIPELINE_STATUS_LABEL,
  countTiles,
  pipelineState,
  priorityScore,
  queueReason,
  sortQueue,
  type PipelineTileCounts,
} from "@/lib/demo-pipeline";
import { loadPipelineItems, type PipelineItem } from "@/lib/demo-pipeline-server";
import { prisma } from "@/lib/prisma";
import { demoVendorIdsBuiltBy } from "@/lib/sales-scope";
import { roleCanHoldApiKeys, roleCanManageAllApiKeys } from "@/lib/store-builder/api-keys";
import { StoreBuilderError } from "@/lib/store-builder/errors";
import type { Caller } from "@/lib/store-builder/types";

/** Most stores listed in `stores`; the queue and follow-ups are never cut. */
export const PIPELINE_TOOL_MAX_STORES = 100;

export type PipelineScope = "mine" | "all";

export type PipelineStoreEntry = {
  store_name: string;
  ref: string | null;
  /** Set when the store came from one of the caller's own Store Builder drafts. */
  draft_id: string | null;
  store_url: string;
  status: string;
  status_label: string;
  /** Why it is in the Today queue; null when it is not. */
  queue_reason: string | null;
  follow_up_due: 1 | 2 | null;
  next_action_at: string | null;
  created_at: string;
  invite_sent_at: string | null;
  last_message_at: string | null;
  messages_after_invite: number;
  snoozed_until: string | null;
  archived_reason: string | null;
  order_count: number;
  claimed: boolean;
  instagram: string | null;
  has_whatsapp_number: boolean;
  has_email: boolean;
};

export type PipelineReport = {
  scope: PipelineScope;
  generated_at: string;
  tiles: PipelineTileCounts;
  /** The Today queue, in the admin page's order. */
  today: { ref: string | null; store_name: string; reason: string }[];
  follow_ups_due: { ref: string | null; store_name: string; follow_up: 1 | 2; due_since: string | null }[];
  stores: PipelineStoreEntry[];
  stores_total: number;
  note: string;
};

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** Pure: the report from loaded items. `draftIdByVendor` maps the caller's committed drafts. */
export function pipelineReport(
  items: readonly PipelineItem[],
  draftIdByVendor: ReadonlyMap<string, string>,
  scope: PipelineScope,
  now: Date,
): PipelineReport {
  const entry = (item: PipelineItem): PipelineStoreEntry => {
    const f = item.facts;
    const state = pipelineState(f, now);
    const inQueue = priorityScore(f, now) !== null;
    return {
      store_name: item.name,
      ref: item.ref,
      draft_id: draftIdByVendor.get(item.id) ?? null,
      store_url: item.storeUrl,
      status: state.status,
      status_label: PIPELINE_STATUS_LABEL[state.status],
      queue_reason: inQueue ? queueReason(f, now) : null,
      follow_up_due: state.followUpDue,
      next_action_at: iso(state.nextActionAt),
      created_at: f.createdAt.toISOString(),
      invite_sent_at: iso(f.inviteSentAt),
      last_message_at: iso(f.lastNudgeAt ?? f.inviteSentAt),
      messages_after_invite: f.nudgeCount,
      snoozed_until: f.snoozedUntil && f.snoozedUntil > now ? f.snoozedUntil.toISOString() : null,
      archived_reason: state.archivedReason,
      order_count: f.orderCount,
      claimed: !f.isDemo,
      instagram: item.instagram,
      has_whatsapp_number: Boolean(item.phone),
      has_email: Boolean(item.contactEmail),
    };
  };

  const queue = sortQueue(items, now);
  const followUps = items.flatMap((item) => {
    if (item.facts.snoozedUntil && item.facts.snoozedUntil > now) return [];
    const state = pipelineState(item.facts, now);
    return state.followUpDue
      ? [{ ref: item.ref, store_name: item.name, follow_up: state.followUpDue, due_since: iso(state.nextActionAt) }]
      : [];
  });

  return {
    scope,
    generated_at: now.toISOString(),
    tiles: countTiles(items.map((i) => i.facts), now),
    today: queue.map((item) => ({ ref: item.ref, store_name: item.name, reason: queueReason(item.facts, now) })),
    follow_ups_due: followUps,
    stores: items.slice(0, PIPELINE_TOOL_MAX_STORES).map(entry),
    stores_total: items.length,
    note:
      "Read-only, the same numbers as the admin Today and demo-stores pages. Record a message you sent with " +
      "mark_outreach_sent (Store Builder stores) or on the admin page; this tool changes nothing.",
  };
}

/** Loads and builds the report for the caller. */
export async function loadPipelineReport(caller: Caller, scope: PipelineScope, now: Date = new Date()): Promise<PipelineReport> {
  const user = await prisma.user.findUnique({ where: { id: caller.userId }, select: { role: true } });
  if (!user || !roleCanHoldApiKeys(user.role)) {
    throw new StoreBuilderError("unauthorized", 401, "This account can no longer read the outreach pipeline.");
  }
  const effective: PipelineScope = scope === "all" && roleCanManageAllApiKeys(user.role) ? "all" : "mine";
  const ids = effective === "mine" ? await demoVendorIdsBuiltBy(`admin:${caller.userId}`) : undefined;
  const [items, drafts] = await Promise.all([
    ids && ids.length === 0 ? Promise.resolve([]) : loadPipelineItems(ids, now),
    prisma.storeDraft.findMany({
      where: { ownerUserId: caller.userId, status: "COMMITTED", committedVendorId: { not: null } },
      select: { id: true, committedVendorId: true },
    }),
  ]);
  const draftIdByVendor = new Map(drafts.flatMap((d) => (d.committedVendorId ? [[d.committedVendorId, d.id] as const] : [])));
  return pipelineReport(items, draftIdByVendor, effective, now);
}
