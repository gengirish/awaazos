/**
 * Store builder — the owner's approval of one draft revision (server only).
 *
 * THE RULE: an agent holding only its API key can never create a store without an
 * independently recorded approval by the draft's owner, made in the owner's signed-in
 * browser session.
 *
 * - `requestApproval` (API-key path) only creates a PENDING request and returns a link to
 *   /approve/<requestId>. The request id is not a secret and grants nothing: the screen
 *   shows nothing unless the signed-in user is the draft's owner.
 * - `approveRequest` is the ONLY function that records an approval. It must ONLY be called
 *   from the server action of the authenticated approval screen
 *   (app/approve/[requestId]/actions.ts), with the session's user id. Never call it from an
 *   MCP tool, an API-key route, the agent chat or any code path that a key can drive.
 * - An approval is bound to: reviewer = owner = tenant, the requesting key (null for the
 *   signed-in chat page), the draft and its exact revision. It is single use (USED at
 *   commit) and good for APPROVAL_TTL_MINUTES after the owner presses Approve. Any edit
 *   bumps the draft's revision, which makes every earlier approval stale.
 * - Nothing returned to an API-key caller carries approval state or commit authority.
 */
import { prisma } from "@/lib/prisma";
import { APPROVAL_REQUEST_TTL_HOURS, APPROVAL_TTL_MINUTES } from "@/lib/store-builder/constants";
import type { CommitPlan } from "@/lib/store-builder/commit-map";
import { draftToCommitPlan } from "@/lib/store-builder/commit-map";
import { openQuestions } from "@/lib/store-builder/draft-map";
import { authorizeCaller, derivedDraftStatus, type DraftStatus } from "@/lib/store-builder/drafts-server";
import { sbError } from "@/lib/store-builder/errors";
import { previewUrl } from "@/lib/store-builder/preview-token";
import type { Caller, OpenQuestion, StoreDraftData } from "@/lib/store-builder/types";
import { appBaseUrl } from "@/lib/storefront-razorpay";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const ID_PATTERN = /^[a-z0-9]{10,40}$/;

export function approvalUrl(requestId: string): string {
  return `${appBaseUrl()}/approve/${requestId}`;
}

// ─── Request (API-key path: creates a PENDING request only) ─────────

export type ApprovalRequestResult = { approvalUrl: string; revision: number; requestExpiresAt: Date };

/**
 * Asks the owner to approve the draft's CURRENT revision. Reuses a still-valid pending
 * request for the same revision and key. Grants nothing by itself.
 */
export async function requestApproval(caller: Caller, draftId: string, now: Date = new Date()): Promise<ApprovalRequestResult> {
  authorizeCaller(caller);
  if (typeof draftId !== "string" || draftId.length === 0 || draftId.length > 64) throw sbError.notFound();
  const draft = await prisma.storeDraft.findFirst({
    where: { id: draftId, ownerUserId: caller.userId },
    select: { id: true, status: true, revision: true, expiresAt: true },
  });
  if (!draft) throw sbError.notFound();
  const status = derivedDraftStatus(draft, now);
  if (status !== "open") throw sbError.closed(status);

  const existing = await prisma.storeDraftApproval.findFirst({
    where: {
      draftId: draft.id,
      revision: draft.revision,
      ownerUserId: caller.userId,
      apiKeyId: caller.apiKeyId,
      status: "PENDING",
      requestExpiresAt: { gt: now },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, revision: true, requestExpiresAt: true },
  });
  if (existing) {
    return { approvalUrl: approvalUrl(existing.id), revision: existing.revision, requestExpiresAt: existing.requestExpiresAt };
  }

  const requestExpiresAt = new Date(
    Math.min(now.getTime() + APPROVAL_REQUEST_TTL_HOURS * HOUR_MS, draft.expiresAt.getTime()),
  );
  const created = await prisma.storeDraftApproval.create({
    data: {
      draftId: draft.id,
      revision: draft.revision,
      ownerUserId: caller.userId,
      apiKeyId: caller.apiKeyId,
      status: "PENDING",
      requestExpiresAt,
    },
    select: { id: true, revision: true, requestExpiresAt: true },
  });
  return { approvalUrl: approvalUrl(created.id), revision: created.revision, requestExpiresAt: created.requestExpiresAt };
}

// ─── Review (the authenticated screen) ──────────────────────────────

export type ApprovalState =
  | "pending" // ready to approve
  | "approved" // approved, not used yet, not expired
  | "approval_expired" // approved but the 30 minutes passed and it was not used
  | "used" // the store was created with it
  | "request_expired" // the link is too old
  | "stale_revision" // the draft changed since the request; the current revision can be approved here
  | "draft_closed"; // committed, discarded or expired draft

export type ApprovalReview = {
  requestId: string;
  draftId: string;
  state: ApprovalState;
  draftStatus: DraftStatus;
  requestedRevision: number;
  currentRevision: number;
  storeName: string | null;
  data: StoreDraftData;
  openQuestions: OpenQuestion[];
  itemsWithoutPrice: { key: string; name: string }[];
  skipped: CommitPlan["skipped"];
  /** Why the draft cannot become a store as it is (no name, no priced item), if so. */
  planError: string | null;
  previewUrl: string | null;
  requestedVia: { channel: string; keyName: string | null };
  requestExpiresAt: Date;
  approvalExpiresAt: Date | null;
  draftExpiresAt: Date;
};

async function loadOwned(sessionUserId: string, requestId: string) {
  if (typeof sessionUserId !== "string" || sessionUserId.length === 0) return null;
  if (typeof requestId !== "string" || !ID_PATTERN.test(requestId)) return null;
  const req = await prisma.storeDraftApproval.findFirst({
    where: { id: requestId, ownerUserId: sessionUserId },
    select: {
      id: true,
      draftId: true,
      revision: true,
      ownerUserId: true,
      apiKeyId: true,
      status: true,
      requestExpiresAt: true,
      approvalExpiresAt: true,
      usedAt: true,
      apiKey: { select: { name: true } },
      draft: {
        select: {
          id: true,
          ownerUserId: true,
          status: true,
          revision: true,
          draft: true,
          previewNonce: true,
          expiresAt: true,
          channel: true,
        },
      },
    },
  });
  // Reviewer must be the owner the request was made for AND the draft's owner.
  if (!req || req.ownerUserId !== sessionUserId || req.draft.ownerUserId !== sessionUserId) return null;
  return req;
}

type OwnedRequest = NonNullable<Awaited<ReturnType<typeof loadOwned>>>;

/** A live approval the owner already gave on this screen for the draft's CURRENT revision (same key). */
async function liveApprovalForCurrent(req: OwnedRequest, now: Date) {
  return prisma.storeDraftApproval.findFirst({
    where: {
      draftId: req.draft.id,
      revision: req.draft.revision,
      ownerUserId: req.ownerUserId,
      reviewerUserId: req.ownerUserId,
      apiKeyId: req.apiKeyId,
      status: "APPROVED",
      usedAt: null,
      approvalExpiresAt: { gt: now },
    },
    orderBy: { approvedAt: "desc" },
    select: { id: true, revision: true, approvalExpiresAt: true },
  });
}

function stateOf(req: OwnedRequest, now: Date): { state: ApprovalState; draftStatus: DraftStatus } {
  const draftStatus = derivedDraftStatus(req.draft, now);
  if (req.status === "USED") return { state: "used", draftStatus };
  if (draftStatus !== "open") return { state: "draft_closed", draftStatus };
  if (req.requestExpiresAt.getTime() <= now.getTime() && req.status === "PENDING") {
    return { state: "request_expired", draftStatus };
  }
  if (req.revision !== req.draft.revision) return { state: "stale_revision", draftStatus };
  if (req.status === "APPROVED") {
    const live = req.approvalExpiresAt !== null && req.approvalExpiresAt.getTime() > now.getTime() && req.usedAt === null;
    return { state: live ? "approved" : "approval_expired", draftStatus };
  }
  return { state: "pending", draftStatus };
}

/** Data for /approve/[requestId], or null (→ 404) unless the signed-in user owns the request and the draft. */
export async function loadApprovalForReview(
  sessionUserId: string,
  requestId: string,
  now: Date = new Date(),
): Promise<ApprovalReview | null> {
  const req = await loadOwned(sessionUserId, requestId);
  if (!req) return null;
  const initial = stateOf(req, now);
  const draftStatus = initial.draftStatus;
  let state = initial.state;
  let approvalExpiresAt = req.approvalExpiresAt;
  if (state === "stale_revision") {
    const live = await liveApprovalForCurrent(req, now);
    if (live) {
      state = "approved";
      approvalExpiresAt = live.approvalExpiresAt;
    }
  }
  const data = req.draft.draft as unknown as StoreDraftData;

  let skipped: CommitPlan["skipped"] = [];
  let planError: string | null = null;
  try {
    skipped = draftToCommitPlan(data, req.draft.id).skipped;
  } catch (err) {
    planError = err instanceof Error && err.name === "StoreBuilderError" ? err.message : "This draft cannot become a store yet.";
  }
  let questions: OpenQuestion[] = [];
  try {
    questions = openQuestions(data);
  } catch {
    questions = [];
  }
  const items = Array.isArray(data?.items) ? data.items : [];

  return {
    requestId: req.id,
    draftId: req.draft.id,
    state,
    draftStatus,
    requestedRevision: req.revision,
    currentRevision: req.draft.revision,
    storeName: data?.profile?.name?.value ?? null,
    data,
    openQuestions: questions,
    itemsWithoutPrice: items
      .filter((i) => !i.placeholder && (i.pricePaise?.value ?? null) === null)
      .map((i) => ({ key: i.key, name: i.name?.value ?? i.key })),
    skipped,
    planError,
    previewUrl: draftStatus === "open" ? previewUrl(req.draft.id, req.draft.previewNonce) : null,
    requestedVia: { channel: req.draft.channel, keyName: req.apiKey?.name ?? null },
    requestExpiresAt: req.requestExpiresAt,
    approvalExpiresAt,
    draftExpiresAt: req.draft.expiresAt,
  };
}

// ─── Approve (ONLY from the authenticated screen's server action) ───

export type ApproveOutcome =
  | { kind: "approved"; revision: number; approvalExpiresAt: Date }
  | { kind: "stale_revision"; currentRevision: number }
  | { kind: "expired" }
  | { kind: "closed"; status: DraftStatus }
  | { kind: "not_found" };

/**
 * Records the owner's approval of `revision`. ONLY call from the server action of
 * app/approve/[requestId] with the signed-in session's user id — never from an API-key path.
 *
 * `revision` is the revision the owner saw on the screen (hidden form field); it must equal
 * the draft's current revision. If the request named an older revision and the owner was
 * shown (and approved) the current one, a new approval is recorded for the current revision,
 * bound to the same requesting key.
 */
export async function approveRequest(
  sessionUserId: string,
  requestId: string,
  opts: { channel: "web"; revision: number },
  now: Date = new Date(),
): Promise<ApproveOutcome> {
  const req = await loadOwned(sessionUserId, requestId);
  if (!req) return { kind: "not_found" };
  const { state, draftStatus } = stateOf(req, now);
  if (state === "used" || state === "draft_closed") return { kind: "closed", status: draftStatus };
  if (state === "request_expired") return { kind: "expired" };
  if (!Number.isInteger(opts.revision) || opts.revision !== req.draft.revision) {
    return { kind: "stale_revision", currentRevision: req.draft.revision };
  }
  const approvalExpiresAt = new Date(now.getTime() + APPROVAL_TTL_MINUTES * MINUTE_MS);
  const approvedFields = {
    status: "APPROVED" as const,
    reviewerUserId: sessionUserId,
    channel: opts.channel,
    approvedAt: now,
    approvalExpiresAt,
  };

  if (req.revision !== req.draft.revision) {
    // The owner approved the revision on screen, which is newer than the one requested.
    const live = await liveApprovalForCurrent(req, now);
    if (live) return { kind: "approved", revision: live.revision, approvalExpiresAt: live.approvalExpiresAt! };
    const created = await prisma.storeDraftApproval.create({
      data: {
        draftId: req.draft.id,
        revision: req.draft.revision,
        ownerUserId: sessionUserId,
        apiKeyId: req.apiKeyId,
        requestExpiresAt: req.requestExpiresAt,
        ...approvedFields,
      },
      select: { revision: true },
    });
    return { kind: "approved", revision: created.revision, approvalExpiresAt };
  }

  if (state === "approved") {
    return { kind: "approved", revision: req.revision, approvalExpiresAt: req.approvalExpiresAt! };
  }

  // pending, or approved-but-lapsed and unused: (re)approve, conditional on the row as read.
  const res = await prisma.storeDraftApproval.updateMany({
    where: {
      id: req.id,
      ownerUserId: sessionUserId,
      revision: req.draft.revision,
      usedAt: null,
      status: state === "pending" ? "PENDING" : "APPROVED",
    },
    data: approvedFields,
  });
  if (res.count === 1) return { kind: "approved", revision: req.revision, approvalExpiresAt };

  // Raced with another click (or a commit). Report what is true now.
  const again = await loadOwned(sessionUserId, requestId);
  if (!again) return { kind: "not_found" };
  const after = stateOf(again, now);
  if (after.state === "approved") {
    return { kind: "approved", revision: again.revision, approvalExpiresAt: again.approvalExpiresAt! };
  }
  if (after.state === "used" || after.state === "draft_closed") return { kind: "closed", status: after.draftStatus };
  if (after.state === "stale_revision") return { kind: "stale_revision", currentRevision: again.draft.revision };
  return { kind: "expired" };
}
