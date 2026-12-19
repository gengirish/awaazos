/**
 * Store builder — draft storage with version history (server only).
 *
 * Rules:
 * 1. Every function takes the authenticated `Caller` and authorises on EVERY call: the
 *    `demo_store:create` scope, and ownership (`ownerUserId = caller.userId`) in the Prisma
 *    `where` itself. An unknown draft and someone else's draft are the same 404.
 * 2. Every edit bumps `revision` (optimistic concurrency: the update is conditional on the
 *    revision read, status OPEN and not expired) and writes a StoreDraftRevision row. A new
 *    revision makes every earlier approval stale, because an approval names one revision.
 * 3. "expired" is derived from `expiresAt` on every read; nothing is written when it passes
 *    (no timers). The daily retention cron deletes expired drafts and their images.
 * 4. Nothing here returns, issues or implies commit authority: no approval data, no token,
 *    no image blob URL. The preview URL is read-only.
 * 5. Never log draft contents, phone numbers or image URLs.
 */
import { randomBytes } from "node:crypto";

import { Prisma, type StoreDraftStatus } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import {
  draftTtlHours,
  MAX_DRAFT_ITEMS,
  MAX_IMAGES_PER_DRAFT,
  MAX_OPEN_DRAFTS_PER_USER,
} from "@/lib/store-builder/constants";
import { draftSummary } from "@/lib/store-builder/draft-map";
import { sbError, StoreBuilderError } from "@/lib/store-builder/errors";
import { deleteDraftImageBlobs, putDraftImage, readDraftImage } from "@/lib/store-builder/image-store-server";
import { previewUrl, parsePreviewParam, verifyPreviewParam } from "@/lib/store-builder/preview-token";
import {
  SCOPE_DEMO_STORE_CREATE,
  type Caller,
  type DraftSummary,
  type IngestedImage,
  type StoreDraftData,
} from "@/lib/store-builder/types";

const HOUR_MS = 60 * 60 * 1000;

export type DraftStatus = DraftSummary["status"];

export type DraftImageView = { id: string; mime: string; bytes: number; width: number | null; height: number | null };

/** What the owner (and their agent) may see of a draft. No approval data, no blob URLs, no nonce. */
export type DraftView = {
  id: string;
  revision: number;
  status: DraftStatus;
  channel: string;
  data: StoreDraftData;
  images: DraftImageView[];
  /** Read-only link; null once the draft is no longer open. */
  previewUrl: string | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
  committedVendorId: string | null;
  committedAt: Date | null;
};

export type DraftListEntry = {
  id: string;
  revision: number;
  status: DraftStatus;
  storeName: string | null;
  itemCount: number;
  previewUrl: string | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
  committedVendorId: string | null;
};

/** Optionally build the data once the new images have ids (logo, banner, item photos point at them). */
export type DraftDataInput = StoreDraftData | ((imageIds: string[]) => StoreDraftData);

export type DraftSource = "create" | "patch" | "instruction" | "add_products" | "image" | "logo" | "banner";

// ─── Authorisation and derived state ────────────────────────────────

/** Throws unless the caller is a user with the store-builder scope. Called first by every entry point. */
export function authorizeCaller(caller: Caller): void {
  if (!caller || typeof caller.userId !== "string" || caller.userId.length === 0) {
    throw new StoreBuilderError("unauthorized", 401, "Missing or invalid API key.");
  }
  if (!Array.isArray(caller.scopes) || !caller.scopes.includes(SCOPE_DEMO_STORE_CREATE)) {
    throw new StoreBuilderError(
      "forbidden_scope",
      403,
      `This key lacks the ${SCOPE_DEMO_STORE_CREATE} scope. Ask the account owner for a key with that scope.`,
    );
  }
}

export function derivedDraftStatus(row: { status: StoreDraftStatus; expiresAt: Date }, now: Date = new Date()): DraftStatus {
  if (row.status === "COMMITTED") return "committed";
  if (row.status === "DISCARDED") return "discarded";
  return row.expiresAt.getTime() <= now.getTime() ? "expired" : "open";
}

/** A new random id for a draft or image (lowercase, URL-safe, so it fits the preview link and external_ref). */
function newId(): string {
  // 96 random bits as hex, after a letter (like a cuid).
  return `d${randomBytes(12).toString("hex")}`;
}

function newPreviewNonce(): string {
  return randomBytes(24).toString("base64url");
}

function asDraftData(json: Prisma.JsonValue): StoreDraftData {
  return json as unknown as StoreDraftData;
}

function toJson(data: StoreDraftData): Prisma.InputJsonValue {
  return data as unknown as Prisma.InputJsonValue;
}

/** Every image a draft points at must be one of its own. */
function assertImageRefs(data: StoreDraftData, imageIds: ReadonlySet<string>): void {
  if (!data || typeof data !== "object" || data.schemaVersion !== 1 || !data.profile || !Array.isArray(data.items)) {
    throw sbError.invalid("The draft is not in the expected shape.");
  }
  if (data.items.length > MAX_DRAFT_ITEMS) {
    throw sbError.invalid(`A draft holds at most ${MAX_DRAFT_ITEMS} items. Remove some first.`);
  }
  const refs = [data.logoImageId, data.bannerImageId, ...data.items.map((i) => i.imageId)];
  for (const ref of refs) {
    if (ref !== null && ref !== undefined && !imageIds.has(ref)) {
      throw sbError.invalid("The draft points at an image that is not part of it.");
    }
  }
}

const VIEW_SELECT = {
  id: true,
  revision: true,
  status: true,
  channel: true,
  draft: true,
  previewNonce: true,
  expiresAt: true,
  createdAt: true,
  updatedAt: true,
  committedVendorId: true,
  committedAt: true,
  images: {
    orderBy: { createdAt: "asc" },
    select: { id: true, mime: true, bytes: true, width: true, height: true },
  },
} satisfies Prisma.StoreDraftSelect;

type ViewRow = Prisma.StoreDraftGetPayload<{ select: typeof VIEW_SELECT }>;

function toView(row: ViewRow, now: Date): DraftView {
  const status = derivedDraftStatus(row, now);
  return {
    id: row.id,
    revision: row.revision,
    status,
    channel: row.channel,
    data: asDraftData(row.draft),
    images: row.images,
    previewUrl: status === "open" ? previewUrl(row.id, row.previewNonce) : null,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    committedVendorId: row.committedVendorId,
    committedAt: row.committedAt,
  };
}

/** The one-screen summary of a view (lib/store-builder/draft-map.ts). */
export function summaryForDraft(view: DraftView): DraftSummary {
  return draftSummary(view.data, {
    draftId: view.id,
    revision: view.revision,
    status: view.status,
    previewUrl: view.previewUrl,
    expiresAt: view.expiresAt,
  });
}

type PutResult = { id: string; blobUrl: string; img: IngestedImage };

async function putImages(draftId: string, images: readonly IngestedImage[]): Promise<PutResult[]> {
  const done: PutResult[] = [];
  try {
    for (const img of images) {
      const { blobUrl } = await putDraftImage(draftId, img);
      done.push({ id: newId(), blobUrl, img });
    }
    return done;
  } catch (err) {
    await deleteBlobsQuietly(done.map((d) => d.blobUrl));
    throw err;
  }
}

async function deleteBlobsQuietly(urls: string[]): Promise<void> {
  if (urls.length === 0) return;
  try {
    await deleteDraftImageBlobs(urls);
  } catch (err) {
    console.error(
      JSON.stringify({ event: "store_draft_blob_delete_failed", count: urls.length, error: err instanceof Error ? err.name : "unknown" }),
    );
  }
}

function imageRow(p: PutResult) {
  return {
    id: p.id,
    blobUrl: p.blobUrl,
    mime: p.img.mime,
    bytes: p.img.bytes.byteLength,
    sha256: p.img.sha256,
    width: p.img.width,
    height: p.img.height,
  };
}

// ─── Create ─────────────────────────────────────────────────────────

export async function createDraft(
  caller: Caller,
  data: DraftDataInput,
  opts: { source?: DraftSource; note?: string | null; images?: IngestedImage[] } = {},
  now: Date = new Date(),
): Promise<DraftView> {
  authorizeCaller(caller);
  const images = opts.images ?? [];
  if (images.length > MAX_IMAGES_PER_DRAFT) {
    throw sbError.invalid(`A draft holds at most ${MAX_IMAGES_PER_DRAFT} images.`);
  }
  const open = await prisma.storeDraft.count({
    where: { ownerUserId: caller.userId, status: "OPEN", expiresAt: { gt: now } },
  });
  if (open >= MAX_OPEN_DRAFTS_PER_USER) {
    throw new StoreBuilderError(
      "quota_exceeded",
      429,
      `You have ${open} open drafts. Discard some with discard_store_draft before starting another.`,
    );
  }

  const draftId = newId();
  const put = await putImages(draftId, images);
  try {
    const built = typeof data === "function" ? data(put.map((p) => p.id)) : data;
    assertImageRefs(built, new Set(put.map((p) => p.id)));
    const row = await prisma.storeDraft.create({
      data: {
        id: draftId,
        ownerUserId: caller.userId,
        apiKeyId: caller.apiKeyId,
        channel: caller.channel,
        status: "OPEN",
        revision: 1,
        draft: toJson(built),
        previewNonce: newPreviewNonce(),
        expiresAt: new Date(now.getTime() + draftTtlHours() * HOUR_MS),
        revisions: {
          create: { revision: 1, data: toJson(built), source: opts.source ?? "create", note: opts.note ?? null },
        },
        images: { create: put.map(imageRow) },
      },
      select: VIEW_SELECT,
    });
    return toView(row, now);
  } catch (err) {
    await deleteBlobsQuietly(put.map((p) => p.blobUrl));
    throw err;
  }
}

// ─── Read ───────────────────────────────────────────────────────────

export async function getDraftForCaller(caller: Caller, draftId: string, now: Date = new Date()): Promise<DraftView> {
  authorizeCaller(caller);
  if (typeof draftId !== "string" || draftId.length === 0 || draftId.length > 64) throw sbError.notFound();
  const row = await prisma.storeDraft.findFirst({
    where: { id: draftId, ownerUserId: caller.userId },
    select: VIEW_SELECT,
  });
  if (!row) throw sbError.notFound();
  return toView(row, now);
}

/** The caller's own drafts, newest first. */
export async function listDraftsForCaller(
  caller: Caller,
  opts: { limit?: number } = {},
  now: Date = new Date(),
): Promise<DraftListEntry[]> {
  authorizeCaller(caller);
  const take = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 100);
  const rows = await prisma.storeDraft.findMany({
    where: { ownerUserId: caller.userId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take,
    select: {
      id: true,
      revision: true,
      status: true,
      draft: true,
      previewNonce: true,
      expiresAt: true,
      createdAt: true,
      updatedAt: true,
      committedVendorId: true,
    },
  });
  return rows.map((r) => {
    const status = derivedDraftStatus(r, now);
    const data = asDraftData(r.draft);
    return {
      id: r.id,
      revision: r.revision,
      status,
      storeName: data?.profile?.name?.value ?? null,
      itemCount: Array.isArray(data?.items) ? data.items.length : 0,
      previewUrl: status === "open" ? previewUrl(r.id, r.previewNonce) : null,
      expiresAt: r.expiresAt,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      committedVendorId: r.committedVendorId,
    };
  });
}

// ─── Update ─────────────────────────────────────────────────────────

function revisionMismatch(current: number, expected: number): StoreBuilderError {
  return new StoreBuilderError(
    "revision_mismatch",
    409,
    `The draft is at revision ${current}, not ${expected}. Call get_store_draft, re-apply your change to revision ${current} and show the user the new summary.`,
    { currentRevision: current },
  );
}

async function assertOpenForCaller(caller: Caller, draftId: string, now: Date) {
  const row = await prisma.storeDraft.findFirst({
    where: { id: draftId, ownerUserId: caller.userId },
    select: { id: true, status: true, revision: true, expiresAt: true, draft: true, images: { select: { id: true } } },
  });
  if (!row) throw sbError.notFound();
  const status = derivedDraftStatus(row, now);
  if (status !== "open") throw sbError.closed(status);
  return row;
}

export async function updateDraft(
  caller: Caller,
  draftId: string,
  args: {
    expectedRevision?: number;
    mutate: (draft: StoreDraftData, ctx: { addedImageIds: string[] }) => StoreDraftData;
    source: DraftSource;
    note?: string | null;
    addImages?: IngestedImage[];
  },
  now: Date = new Date(),
): Promise<DraftView> {
  authorizeCaller(caller);
  if (typeof draftId !== "string" || draftId.length === 0 || draftId.length > 64) throw sbError.notFound();
  const row = await assertOpenForCaller(caller, draftId, now);
  if (args.expectedRevision !== undefined && args.expectedRevision !== row.revision) {
    throw revisionMismatch(row.revision, args.expectedRevision);
  }
  const addImages = args.addImages ?? [];
  if (row.images.length + addImages.length > MAX_IMAGES_PER_DRAFT) {
    throw sbError.invalid(`A draft holds at most ${MAX_IMAGES_PER_DRAFT} images; this one has ${row.images.length}.`);
  }

  const put = await putImages(draftId, addImages);
  try {
    const current = structuredClone(asDraftData(row.draft));
    const next = args.mutate(current, { addedImageIds: put.map((p) => p.id) });
    assertImageRefs(next, new Set([...row.images.map((i) => i.id), ...put.map((p) => p.id)]));
    const nextRevision = row.revision + 1;

    await prisma.$transaction(async (tx) => {
      const res = await tx.storeDraft.updateMany({
        where: { id: draftId, ownerUserId: caller.userId, revision: row.revision, status: "OPEN", expiresAt: { gt: now } },
        data: { revision: nextRevision, draft: toJson(next) },
      });
      if (res.count !== 1) {
        const fresh = await tx.storeDraft.findFirst({
          where: { id: draftId, ownerUserId: caller.userId },
          select: { status: true, revision: true, expiresAt: true },
        });
        if (!fresh) throw sbError.notFound();
        const status = derivedDraftStatus(fresh, now);
        if (status !== "open") throw sbError.closed(status);
        throw revisionMismatch(fresh.revision, row.revision);
      }
      await tx.storeDraftRevision.create({
        data: { draftId, revision: nextRevision, data: toJson(next), source: args.source, note: args.note?.slice(0, 200) ?? null },
      });
      if (put.length > 0) {
        await tx.storeDraftImage.createMany({ data: put.map((p) => ({ ...imageRow(p), draftId })) });
      }
    });
  } catch (err) {
    await deleteBlobsQuietly(put.map((p) => p.blobUrl));
    throw err;
  }
  return getDraftForCaller(caller, draftId, now);
}

// ─── Discard ────────────────────────────────────────────────────────

const CONTACT_FIELDS = ["phone", "whatsapp", "instagram"] as const;

/** A copy of stored draft JSON with the contact fields emptied. Lenient: revision rows are plain JSON. */
export function scrubContactFields(json: unknown): unknown {
  if (!json || typeof json !== "object") return json;
  const copy = structuredClone(json) as { profile?: Record<string, unknown> };
  if (copy.profile && typeof copy.profile === "object") {
    for (const field of CONTACT_FIELDS) {
      if (field in copy.profile) copy.profile[field] = { value: null, confidence: 0, source: "user" };
    }
  }
  return copy;
}

/**
 * Closes the draft for good: status DISCARDED, images deleted, old preview links dead (new
 * nonce), contact fields scrubbed from the draft and every revision row. Discarding a
 * discarded draft is a no-op; a committed one is refused.
 */
export async function discardDraft(caller: Caller, draftId: string): Promise<{ discarded: true }> {
  authorizeCaller(caller);
  if (typeof draftId !== "string" || draftId.length === 0 || draftId.length > 64) throw sbError.notFound();
  const row = await prisma.storeDraft.findFirst({
    where: { id: draftId, ownerUserId: caller.userId },
    select: { id: true, status: true, draft: true, images: { select: { blobUrl: true } } },
  });
  if (!row) throw sbError.notFound();
  if (row.status === "COMMITTED") throw sbError.closed("committed");

  const blobUrls = row.images.map((i) => i.blobUrl);
  await prisma.$transaction(async (tx) => {
    const res = await tx.storeDraft.updateMany({
      where: { id: draftId, ownerUserId: caller.userId, status: { in: ["OPEN", "DISCARDED"] } },
      data: {
        status: "DISCARDED",
        previewNonce: newPreviewNonce(),
        draft: scrubContactFields(row.draft) as Prisma.InputJsonValue,
      },
    });
    if (res.count !== 1) throw sbError.closed("committed");
    const revisions = await tx.storeDraftRevision.findMany({ where: { draftId }, select: { id: true, data: true } });
    for (const r of revisions) {
      await tx.storeDraftRevision.update({
        where: { id: r.id },
        data: { data: scrubContactFields(r.data) as Prisma.InputJsonValue },
      });
    }
    await tx.storeDraftImage.deleteMany({ where: { draftId } });
    // Nothing left to approve.
    await tx.storeDraftApproval.deleteMany({ where: { draftId, status: { not: "USED" } } });
  });
  await deleteBlobsQuietly(blobUrls);
  return { discarded: true };
}

// ─── Public preview (token-gated, read-only) ────────────────────────

export type DraftPreview = {
  draftId: string;
  revision: number;
  data: StoreDraftData;
  imageIds: string[];
  expiresAt: Date;
};

async function previewRow(param: string, now: Date) {
  const parsed = parsePreviewParam(param);
  if (!parsed) return null;
  const row = await prisma.storeDraft.findUnique({
    where: { id: parsed.draftId },
    select: {
      id: true,
      status: true,
      revision: true,
      draft: true,
      previewNonce: true,
      expiresAt: true,
      images: { select: { id: true, blobUrl: true } },
    },
  });
  if (!row) return null;
  if (verifyPreviewParam(param, row.previewNonce) !== row.id) return null;
  if (derivedDraftStatus(row, now) !== "open") return null;
  return row;
}

/** For /preview/[param]: only an OPEN, unexpired draft whose link is current; otherwise null (→ 404). */
export async function loadDraftForPreview(param: string, now: Date = new Date()): Promise<DraftPreview | null> {
  const row = await previewRow(param, now);
  if (!row) return null;
  return {
    draftId: row.id,
    revision: row.revision,
    data: asDraftData(row.draft),
    imageIds: row.images.map((i) => i.id),
    expiresAt: row.expiresAt,
  };
}

/** For /api/preview/[param]/image/[imageId]: the bytes of one of that draft's images, or null. */
export async function loadDraftImageForPreview(
  param: string,
  imageId: string,
  now: Date = new Date(),
): Promise<{ bytes: Uint8Array; mime: string } | null> {
  const row = await previewRow(param, now);
  if (!row) return null;
  const image = row.images.find((i) => i.id === imageId);
  if (!image) return null;
  return readDraftImage(image.blobUrl);
}
