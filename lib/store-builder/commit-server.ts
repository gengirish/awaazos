/**
 * Store builder — confirm a draft into a demo store (server only).
 *
 * `confirmDraft` is the only way a draft becomes a store, and it needs ALL of:
 * - the caller owns the draft (tenant = caller.userId) and has the demo_store:create scope;
 * - the draft is OPEN, unexpired and at exactly the revision the caller names;
 * - an APPROVED, unused, unexpired StoreDraftApproval for that draft and revision, whose
 *   owner and reviewer are the caller's user and whose key is the caller's key (null-safe:
 *   an approval requested without a key matches only a keyless caller). Approvals are
 *   recorded only by the owner's signed-in approval screen (approvals-server.ts).
 *
 * Idempotent: the store is created by createDemoStore with external_ref = draftExternalRef(id),
 * so two concurrent confirms resolve to one Vendor; the approval → USED and draft → COMMITTED
 * writes are conditional, and the loser of the race returns the winner's store. A draft that is
 * already COMMITTED returns its store to its owner, whatever revision is named.
 */
import { put } from "@vercel/blob";

import { DemoStoreError, createDemoStore, deleteDemoStore, publicStoreUrl } from "@/lib/demo-store";
import { prisma } from "@/lib/prisma";
import { demoStoreTtlDays, draftExternalRef } from "@/lib/store-builder/constants";
import { draftToCommitPlan, type CommitPlan } from "@/lib/store-builder/commit-map";
import { authorizeCaller, derivedDraftStatus } from "@/lib/store-builder/drafts-server";
import { sbError, StoreBuilderError } from "@/lib/store-builder/errors";
import { deleteDraftImageBlobs, readDraftImage } from "@/lib/store-builder/image-store-server";
import { assertStoreQuota } from "@/lib/store-builder/quota-server";
import type { Caller, StoreDraftData } from "@/lib/store-builder/types";

const DAY_MS = 24 * 60 * 60 * 1000;

export type ConfirmResult = {
  storeId: string;
  slug: string;
  storeUrl: string;
  skipped: CommitPlan["skipped"];
  /** true when this call found the draft already committed (or lost a race to the call that did). */
  alreadyCommitted: boolean;
};

function approvalRequired(revision: number): StoreBuilderError {
  return new StoreBuilderError(
    "approval_required",
    403,
    `The owner has not approved revision ${revision}. Call request_store_approval, show the user the summary and send them to the approval_url; then call confirm_store_draft again.`,
    { revision },
  );
}

function skippedOf(data: StoreDraftData, draftId: string): CommitPlan["skipped"] {
  try {
    return draftToCommitPlan(data, draftId).skipped;
  } catch {
    return [];
  }
}

async function committedResult(vendorId: string, data: StoreDraftData, draftId: string): Promise<ConfirmResult> {
  const v = await prisma.vendor.findUnique({ where: { id: vendorId }, select: { id: true, slug: true } });
  if (!v) throw sbError.closed("committed");
  return { storeId: v.id, slug: v.slug, storeUrl: publicStoreUrl(v.slug), skipped: skippedOf(data, draftId), alreadyCommitted: true };
}

const DEMO_STORE_MESSAGES: Record<string, string> = {
  rate_limited: "Too many demo stores were created in the last 24 hours. Try again tomorrow.",
  ref_deleted: "The store for this draft was deleted. Start a new draft with create_store_draft.",
  demo_owner_not_configured: "Store creation is not configured on this server. Tell the AwaazDo team.",
  slug_unavailable: "No free store link could be found for this name. Change the store name and try again.",
};

function demoStoreFailed(err: DemoStoreError): StoreBuilderError {
  const message = DEMO_STORE_MESSAGES[err.code] ?? "The store could not be created. Try again later.";
  const status = err.status >= 400 && err.status < 600 ? err.status : 500;
  return new StoreBuilderError("demo_store_failed", status, message, { reason: err.code });
}

export async function confirmDraft(caller: Caller, draftId: string, revision: number, now: Date = new Date()): Promise<ConfirmResult> {
  authorizeCaller(caller);
  if (typeof draftId !== "string" || draftId.length === 0 || draftId.length > 64) throw sbError.notFound();
  const draft = await prisma.storeDraft.findFirst({
    where: { id: draftId, ownerUserId: caller.userId },
    select: { id: true, status: true, revision: true, expiresAt: true, draft: true, committedVendorId: true },
  });
  if (!draft) throw sbError.notFound();
  const data = draft.draft as unknown as StoreDraftData;

  if (draft.status === "COMMITTED" && draft.committedVendorId) {
    return committedResult(draft.committedVendorId, data, draft.id);
  }
  const status = derivedDraftStatus(draft, now);
  if (status !== "open") throw sbError.closed(status);
  if (!Number.isInteger(revision) || draft.revision !== revision) {
    throw new StoreBuilderError(
      "revision_mismatch",
      409,
      `Revision ${String(revision)} is not the draft's current revision (${draft.revision}). Show the user the summary of revision ${draft.revision}, call request_store_approval for it, and confirm revision ${draft.revision} once they approve.`,
      { currentRevision: draft.revision },
    );
  }

  const approval = await prisma.storeDraftApproval.findFirst({
    where: {
      draftId: draft.id,
      revision,
      ownerUserId: caller.userId,
      reviewerUserId: caller.userId,
      apiKeyId: caller.apiKeyId,
      status: "APPROVED",
      usedAt: null,
      approvalExpiresAt: { gt: now },
    },
    orderBy: { approvedAt: "desc" },
    select: { id: true },
  });
  if (!approval) {
    const lapsed = await prisma.storeDraftApproval.count({
      where: {
        draftId: draft.id,
        revision,
        ownerUserId: caller.userId,
        apiKeyId: caller.apiKeyId,
        status: "APPROVED",
        usedAt: null,
      },
    });
    if (lapsed > 0) {
      throw new StoreBuilderError(
        "approval_required",
        403,
        `The owner's approval of revision ${revision} has expired. Call request_store_approval again and ask the user to approve on the approval_url; then call confirm_store_draft again.`,
        { revision },
      );
    }
    throw approvalRequired(revision);
  }

  await assertStoreQuota(caller);
  const plan = draftToCommitPlan(data, draft.id);
  const input = { ...plan.input, external_ref: draftExternalRef(draft.id) };
  const actor = caller.apiKeyId ? `mcp:${caller.apiKeyId}` : `user:${caller.userId}`;

  let store: Awaited<ReturnType<typeof createDemoStore>>;
  try {
    store = await createDemoStore(input, actor, { demoExpiresAt: new Date(now.getTime() + demoStoreTtlDays() * DAY_MS) });
  } catch (err) {
    if (err instanceof DemoStoreError) throw demoStoreFailed(err);
    throw err;
  }

  const won = await prisma
    .$transaction(async (tx) => {
      const used = await tx.storeDraftApproval.updateMany({
        where: { id: approval.id, status: "APPROVED", usedAt: null },
        data: { status: "USED", usedAt: now },
      });
      if (used.count !== 1) throw new LostRace();
      const done = await tx.storeDraft.updateMany({
        where: { id: draft.id, ownerUserId: caller.userId, status: "OPEN", revision },
        data: { status: "COMMITTED", committedVendorId: store.store_id, committedAt: now },
      });
      if (done.count !== 1) throw new LostRace();
      return true;
    })
    .catch((err: unknown) => {
      if (err instanceof LostRace) return false;
      throw err;
    });

  if (!won) {
    const fresh = await prisma.storeDraft.findFirst({
      where: { id: draft.id, ownerUserId: caller.userId },
      select: { status: true, committedVendorId: true, draft: true },
    });
    if (fresh?.status === "COMMITTED" && fresh.committedVendorId) {
      return committedResult(fresh.committedVendorId, fresh.draft as unknown as StoreDraftData, draft.id);
    }
    // The draft was discarded (or changed) while the store was being built: don't leave the store behind.
    if (store.created) {
      await deleteDemoStore(input.external_ref, "store-builder").catch(() => undefined);
    }
    throw approvalRequired(revision);
  }

  await promoteImages(draft.id, store.store_id, plan).catch((err: unknown) => {
    console.error(
      JSON.stringify({ event: "store_builder_image_promotion_failed", error: err instanceof Error ? err.name : "unknown" }),
    );
  });
  await deleteRemainingDraftImages(draft.id);

  return { storeId: store.store_id, slug: store.slug, storeUrl: store.public_url, skipped: plan.skipped, alreadyCommitted: false };
}

class LostRace extends Error {}

// ─── Images ─────────────────────────────────────────────────────────

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/**
 * Copies the draft's chosen logo, banner and item photos from the PRIVATE draft store into
 * the PUBLIC store-image paths the app already uses (store/<vendorId>/<kind>, menu/<vendorId>/<itemId>),
 * and points the demo store at them. Best effort: no Blob token → nothing promoted.
 */
async function promoteImages(draftId: string, vendorId: string, plan: CommitPlan): Promise<void> {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  const wanted = [plan.images.logoImageId, plan.images.bannerImageId, ...Object.values(plan.images.itemImageIds)].filter(
    (id): id is string => typeof id === "string",
  );
  if (!token || wanted.length === 0) return;
  const rows = await prisma.storeDraftImage.findMany({ where: { draftId, id: { in: wanted } }, select: { id: true, blobUrl: true } });
  const blobOf = new Map(rows.map((r) => [r.id, r.blobUrl]));

  async function upload(imageId: string | null, path: (ext: string) => string): Promise<string | null> {
    const blobUrl = imageId ? blobOf.get(imageId) : undefined;
    if (!blobUrl) return null;
    const img = await readDraftImage(blobUrl);
    const ext = img ? EXT[img.mime] : undefined;
    if (!img || !ext) return null;
    const res = await put(path(ext), Buffer.from(img.bytes), {
      access: "public",
      token: token!,
      contentType: img.mime,
      addRandomSuffix: true,
    });
    return res.url;
  }

  for (const kind of ["logo", "banner"] as const) {
    const url = await upload(kind === "logo" ? plan.images.logoImageId : plan.images.bannerImageId, (ext) => `store/${vendorId}/${kind}.${ext}`);
    if (url) {
      await prisma.vendor.updateMany({ where: { id: vendorId, isDemo: true }, data: kind === "logo" ? { logoUrl: url } : { bannerUrl: url } });
    }
  }

  const names = Object.keys(plan.images.itemImageIds);
  if (names.length === 0) return;
  const items = await prisma.menuItem.findMany({ where: { vendorId, name: { in: names } }, select: { id: true, name: true } });
  for (const item of items) {
    const url = await upload(plan.images.itemImageIds[item.name] ?? null, (ext) => `menu/${vendorId}/${item.id}.${ext}`);
    if (url) {
      await prisma.menuItem.updateMany({ where: { id: item.id, vendorId, vendor: { isDemo: true } }, data: { imageUrl: url } });
    }
  }
}

async function deleteRemainingDraftImages(draftId: string): Promise<void> {
  const rows = await prisma.storeDraftImage.findMany({ where: { draftId }, select: { id: true, blobUrl: true } });
  if (rows.length === 0) return;
  await prisma.storeDraftImage.deleteMany({ where: { draftId, id: { in: rows.map((r) => r.id) } } });
  try {
    await deleteDraftImageBlobs(rows.map((r) => r.blobUrl));
  } catch (err) {
    console.error(
      JSON.stringify({ event: "store_draft_blob_delete_failed", count: rows.length, error: err instanceof Error ? err.name : "unknown" }),
    );
  }
}
