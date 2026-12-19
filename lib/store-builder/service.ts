/**
 * Store builder — the one service every adapter calls (MCP server, admin chat page, a
 * future WhatsApp adapter). Adapters only authenticate, call these functions and render
 * the result or the StoreBuilderError; no rule lives in an adapter.
 *
 * Every operation runs the same checks: caller scope (requireScope), draft ownership
 * (inside drafts-server / approvals-server / commit-server, on every call), quotas where
 * something is created, and input validation with the Zod schemas exported here (the MCP
 * tools reuse them). Results are snake_case plain JSON for agents.
 *
 * Approval is NOT here. A store is created only by confirmStoreDraft, which succeeds only
 * when the owner approved that exact revision on /approve/<id> in their own signed-in
 * session (lib/store-builder/approvals-server.ts approveRequest, called only by that
 * screen's server action). Nothing in this file can record an approval, and no read
 * returns anything that grants one.
 */
import { z } from "zod";

import { applyPipelineAction } from "@/lib/demo-pipeline-server";
import { DemoStoreError } from "@/lib/demo-store";
import { putDemoStoreImage } from "@/lib/demo-store-image";
import { prisma } from "@/lib/prisma";
import { makeLimiter } from "@/lib/ratelimit";
import { requestApproval } from "@/lib/store-builder/approvals-server";
import { requireScope } from "@/lib/store-builder/auth-server";
import { confirmDraft } from "@/lib/store-builder/commit-server";
import { MAX_IMAGES_PER_CALL, MAX_TEXT_CHARS, draftExternalRef } from "@/lib/store-builder/constants";
import { extractionToDraft, mergeExtractionIntoDraft } from "@/lib/store-builder/draft-map";
import { applyDraftPatch } from "@/lib/store-builder/draft-patch";
import {
  createDraft,
  discardDraft,
  getDraftForCaller,
  listDraftsForCaller,
  summaryForDraft,
  derivedDraftStatus,
  updateDraft,
  type DraftView,
} from "@/lib/store-builder/drafts-server";
import { StoreBuilderError, sbError } from "@/lib/store-builder/errors";
import { extractStoreDetails } from "@/lib/store-builder/extract";
import { ingestImages } from "@/lib/store-builder/image";
import { instructionToPatch } from "@/lib/store-builder/instruction";
import { anthropicModelClient } from "@/lib/store-builder/model-client";
import { loadPipelineReport, type PipelineReport } from "@/lib/store-builder/pipeline-server";
import { assertDraftQuota } from "@/lib/store-builder/quota-server";
import {
  DEMO_CATEGORY_KEYS,
  SCOPE_DEMO_STORE_CREATE,
  draftPatchSchema,
  newItemSchema,
  type Caller,
  type DraftPatch,
  type Extraction,
  type ImageInput,
  type ModelClient,
} from "@/lib/store-builder/types";

/** Model calls cost money: at most this many extractions / instructions per key (or user) per hour. */
export const modelCallLimiter = makeLimiter({ name: "store-builder-model", windowMs: 60 * 60_000, max: 30 });

export type ServiceDeps = {
  /** Tests pass a fake; production uses the Anthropic client. */
  model?: ModelClient;
  /** Passed through to ingestImages (tests fake DNS / HTTP). */
  imageDeps?: Parameters<typeof ingestImages>[1];
};

// ─── Input schemas (shared with the MCP tool definitions) ───────────

export const imageInputSchema = z
  .object({
    base64: z.string().min(1).max(8_000_000).optional().describe("Image bytes as base64, with or without a data: URL prefix"),
    mime_type: z.enum(["image/jpeg", "image/png", "image/webp"]).optional(),
    url: z.string().url().max(2048).optional().describe("A direct https link to an image file (not an Instagram or other login page)"),
  })
  .strict()
  .refine((v) => (v.base64 ? 1 : 0) + (v.url ? 1 : 0) === 1, "Give exactly one of base64 or url");
export type ImageInputJson = z.infer<typeof imageInputSchema>;

const textSchema = z.string().trim().min(1).max(MAX_TEXT_CHARS);
const imagesSchema = z.array(imageInputSchema).min(1).max(MAX_IMAGES_PER_CALL);
export const draftIdSchema = z.string().trim().min(1).max(64);
const revisionSchema = z.number().int().min(1);

export const extractInputSchema = z
  .object({ text: textSchema.optional(), images: imagesSchema.optional() })
  .strict()
  .refine((v) => v.text || v.images, "Send text, images, or both");

const confidence = z.number().min(0).max(1);
const source = z.enum(["text", "image", "inferred", "user", "placeholder"]);
const fieldOf = <T extends z.ZodTypeAny>(value: T) =>
  z.object({ value: value.nullable(), confidence, source }).strict();
const str = (max: number) => fieldOf(z.string().max(max));

/** An Extraction as extract_store_details returned it. Re-validated: an agent may have edited it. */
export const extractionSchema = z
  .object({
    business: z
      .object({
        name: str(120),
        category: fieldOf(z.enum(DEMO_CATEGORY_KEYS)),
        tagline: str(120),
        area: str(120),
        phone: str(20),
        instagram: str(60),
        whatsapp: str(20),
        languageHint: fieldOf(z.enum(["en", "hi", "te", "kn", "ta"])),
      })
      .strict(),
    items: z
      .array(
        z
          .object({
            name: str(80),
            description: str(200),
            pricePaise: fieldOf(z.number().int().min(1).max(10_000_000)),
            unit: str(16),
            category: str(40),
            variants: z.array(z.object({ label: z.string().max(40), pricePaise: z.number().int().min(1).max(10_000_000).nullable() }).strict()).max(20),
            sourceImageIndex: z.number().int().min(0).max(50).nullable(),
          })
          .strict(),
      )
      .max(100),
    cutoffHints: z.array(str(120)).max(5),
    brandColours: z.array(fieldOf(z.string().regex(/^#[0-9a-f]{6}$/i))).max(5),
    crops: z
      .array(
        z
          .object({
            imageIndex: z.number().int().min(0).max(50),
            kind: z.enum(["logo", "product"]),
            box: z.object({ x: confidence, y: confidence, w: confidence, h: confidence }).strict(),
            itemName: z.string().max(80).nullable(),
          })
          .strict(),
      )
      .max(50),
    images: z
      .array(
        z
          .object({
            index: z.number().int().min(0).max(50),
            usable: z.boolean(),
            kind: z.enum(["profile_screenshot", "menu", "product_photo", "visiting_card", "other", "unreadable"]),
            reason: z.string().max(300).nullable(),
          })
          .strict(),
      )
      .max(50),
    notes: z.array(z.string().max(300)).max(20),
  })
  .strict();

export const createDraftInputSchema = z
  .object({
    extraction: extractionSchema.optional(),
    text: textSchema.optional(),
    images: imagesSchema.optional(),
  })
  .strict()
  .refine((v) => v.extraction || v.text || v.images, "Send an extraction, text, images, or a mix");

export const updateDraftInputSchema = z
  .object({
    draft_id: draftIdSchema,
    patch: draftPatchSchema.optional(),
    instruction: z.string().trim().min(1).max(1000).optional(),
    expected_revision: revisionSchema.optional(),
  })
  .strict()
  .refine((v) => (v.patch ? 1 : 0) + (v.instruction ? 1 : 0) === 1, "Give exactly one of patch or instruction");

export const addProductsInputSchema = z
  .object({
    draft_id: draftIdSchema,
    items: z.array(newItemSchema).min(1).max(50).optional(),
    images: imagesSchema.optional(),
    expected_revision: revisionSchema.optional(),
  })
  .strict()
  .refine((v) => v.items || v.images, "Send items, images, or both");

export const confirmInputSchema = z.object({ draft_id: draftIdSchema, revision: revisionSchema }).strict();

// ─── Helpers ────────────────────────────────────────────────────────

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (r.success) return r.data;
  const problems = r.error.issues.slice(0, 8).map((i) => `${i.path.join(".") || "(input)"}: ${i.message}`);
  throw sbError.invalid(`Invalid input — ${problems.join("; ")}`, { problems });
}

function toImageInputs(images: ImageInputJson[] | undefined): ImageInput[] {
  return (images ?? []).map((i) =>
    i.url ? { kind: "url" as const, url: i.url } : { kind: "base64" as const, data: i.base64 ?? "", mimeType: i.mime_type },
  );
}

async function limitModelCalls(caller: Caller): Promise<void> {
  const rl = await modelCallLimiter.check(caller.apiKeyId ? `key:${caller.apiKeyId}` : `user:${caller.userId}`);
  if (!rl.ok) {
    const retryAfterSec = Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000));
    throw new StoreBuilderError(
      "rate_limited",
      429,
      `Too many image/text readings this hour (limit ${rl.limit}). Try again in about ${Math.ceil(retryAfterSec / 60)} minutes, or send structured edits (patch / items), which need no reading.`,
      { retryAfterSec },
    );
  }
}

function model(deps: ServiceDeps): ModelClient {
  return deps.model ?? anthropicModelClient();
}

/** Agent-supplied extractions can't be checked against the input, so their confidence is capped. */
function distrust(ex: Extraction): Extraction {
  const cap = <T extends { confidence: number }>(f: T): T => ({ ...f, confidence: Math.min(f.confidence, 0.9) });
  return {
    ...ex,
    business: Object.fromEntries(Object.entries(ex.business).map(([k, f]) => [k, cap(f)])) as Extraction["business"],
    items: ex.items.map((it) => ({
      ...it,
      name: cap(it.name),
      description: cap(it.description),
      pricePaise: cap(it.pricePaise),
      unit: cap(it.unit),
      category: cap(it.category),
    })),
  };
}

export type DraftResult = {
  draft_id: string;
  revision: number;
  status: DraftView["status"];
  summary: string;
  open_questions: { path: string; severity: string; question: string }[];
  preview_url: string | null;
  expires_at: string;
  item_count: number;
  items_without_price: number;
  next_step: string;
};

function draftResult(view: DraftView): DraftResult {
  const s = summaryForDraft(view);
  const nextStep =
    view.status !== "open"
      ? `This draft is ${view.status}.`
      : s.openQuestions.length > 0
        ? "Show the user the summary and ask the open questions; apply answers with update_store_draft. When the user is happy, call request_store_approval."
        : "Show the user the summary and preview_url. When they are happy, call request_store_approval.";
  return {
    draft_id: view.id,
    revision: view.revision,
    status: view.status,
    summary: s.text,
    open_questions: s.openQuestions.map((q) => ({ path: q.path, severity: q.severity, question: q.question })),
    preview_url: view.previewUrl,
    expires_at: view.expiresAt.toISOString(),
    item_count: s.itemCount,
    items_without_price: s.itemsWithoutPrice,
    next_step: nextStep,
  };
}

// ─── Operations ─────────────────────────────────────────────────────

/** Read text and/or images into structured fields with confidence. Creates nothing. */
export async function extractStoreDetailsOp(caller: Caller, input: unknown, deps: ServiceDeps = {}): Promise<Extraction> {
  requireScope(caller, SCOPE_DEMO_STORE_CREATE);
  const body = parse(extractInputSchema, input);
  await limitModelCalls(caller);
  const images = body.images ? await ingestImages(toImageInputs(body.images), deps.imageDeps) : [];
  return extractStoreDetails({ text: body.text, images }, model(deps));
}

/** A new draft from an extraction, text, images or a mix. Images are kept (stripped, private) for the draft's life. */
export async function createStoreDraftOp(caller: Caller, input: unknown, deps: ServiceDeps = {}): Promise<DraftResult> {
  requireScope(caller, SCOPE_DEMO_STORE_CREATE);
  const body = parse(createDraftInputSchema, input);
  await assertDraftQuota(caller);

  const images = body.images ? await ingestImages(toImageInputs(body.images), deps.imageDeps) : [];
  let extraction: Extraction | null = body.extraction ? distrust(body.extraction as Extraction) : null;
  if (body.text || images.length > 0) {
    await limitModelCalls(caller);
    const read = await extractStoreDetails({ text: body.text, images }, model(deps));
    extraction = extraction ? mergeExtractions(extraction, read) : read;
  }
  if (!extraction) throw sbError.invalid("Nothing to build a draft from.");
  const ex = extraction;
  const view = await createDraft(caller, () => extractionToDraft(ex), { source: "create", images });
  return draftResult(view);
}

function mergeExtractions(a: Extraction, b: Extraction): Extraction {
  // Draft-level merge handles dedupe; here we only need one Extraction to start from.
  return { ...b, items: [...a.items, ...b.items], notes: [...a.notes, ...b.notes].slice(0, 20), business: a.business.name.value ? a.business : b.business };
}

/** Read-only. Never returns anything that can authorise a commit. */
export async function getStoreDraftOp(caller: Caller, input: unknown): Promise<DraftResult & { approval_status: ApprovalStatus }> {
  requireScope(caller, SCOPE_DEMO_STORE_CREATE);
  const { draft_id } = parse(z.object({ draft_id: draftIdSchema }).strict(), input);
  const view = await getDraftForCaller(caller, draft_id);
  return { ...draftResult(view), approval_status: await approvalStatus(view, caller) };
}

export type ApprovalStatus =
  | "none" // never requested for this revision
  | "pending" // requested, the owner has not approved yet
  | "approved" // the owner approved this revision; confirm_store_draft will work (once, soon)
  | "expired" // approved but not used in time, or the link expired; request again
  | "used"
  | "not_applicable"; // draft not open

async function approvalStatus(view: DraftView, caller: Caller): Promise<ApprovalStatus> {
  if (view.status === "committed") return "used";
  if (view.status !== "open") return "not_applicable";
  const now = new Date();
  const rows = await prisma.storeDraftApproval.findMany({
    where: { draftId: view.id, revision: view.revision, ownerUserId: caller.userId, apiKeyId: caller.apiKeyId },
    select: { status: true, requestExpiresAt: true, approvalExpiresAt: true, usedAt: true },
    orderBy: { createdAt: "desc" },
    take: 5,
  });
  if (rows.length === 0) return "none";
  if (rows.some((r) => r.status === "APPROVED" && !r.usedAt && r.approvalExpiresAt && r.approvalExpiresAt > now)) return "approved";
  if (rows.some((r) => r.status === "PENDING" && r.requestExpiresAt > now)) return "pending";
  if (rows.some((r) => r.status === "USED")) return "used";
  return "expired";
}

export async function listStoreDraftsOp(caller: Caller): Promise<{ drafts: Record<string, unknown>[] }> {
  requireScope(caller, SCOPE_DEMO_STORE_CREATE);
  const rows = await listDraftsForCaller(caller);
  return {
    drafts: rows.map((d) => ({
      draft_id: d.id,
      revision: d.revision,
      status: d.status,
      store_name: d.storeName,
      item_count: d.itemCount,
      preview_url: d.previewUrl,
      expires_at: d.expiresAt.toISOString(),
      updated_at: d.updatedAt.toISOString(),
      committed: d.committedVendorId !== null,
    })),
  };
}

/** Creates a pending approval request only. It approves nothing. */
export async function requestStoreApprovalOp(caller: Caller, input: unknown) {
  requireScope(caller, SCOPE_DEMO_STORE_CREATE);
  const { draft_id } = parse(z.object({ draft_id: draftIdSchema }).strict(), input);
  const r = await requestApproval(caller, draft_id);
  return {
    approval_url: r.approvalUrl,
    revision: r.revision,
    link_expires_at: r.requestExpiresAt.toISOString(),
    next_step:
      "Send the user to approval_url. They must open it themselves, signed in to AwaazDo, check the store and press Approve. Then call confirm_store_draft with this revision. Any edit before that needs a new approval.",
  };
}

export async function updateStoreDraftOp(caller: Caller, input: unknown, deps: ServiceDeps = {}): Promise<DraftResult> {
  requireScope(caller, SCOPE_DEMO_STORE_CREATE);
  const body = parse(updateDraftInputSchema, input);
  let patch: DraftPatch;
  let expected = body.expected_revision;
  if (body.patch) {
    patch = body.patch;
  } else {
    const current = await getDraftForCaller(caller, body.draft_id);
    if (current.status !== "open") throw sbError.closed(current.status);
    await limitModelCalls(caller);
    patch = await instructionToPatch(body.instruction ?? "", current.data, model(deps));
    // The patch was worked out against this revision; refuse to apply it to a newer one.
    expected = expected ?? current.revision;
  }
  const view = await updateDraft(caller, body.draft_id, {
    expectedRevision: expected,
    mutate: (d) => applyDraftPatch(d, patch),
    source: body.patch ? "patch" : "instruction",
    note: body.instruction ? body.instruction.slice(0, 200) : null,
  });
  return draftResult(view);
}

export async function addProductsOp(caller: Caller, input: unknown, deps: ServiceDeps = {}): Promise<DraftResult> {
  requireScope(caller, SCOPE_DEMO_STORE_CREATE);
  const body = parse(addProductsInputSchema, input);
  const images = body.images ? await ingestImages(toImageInputs(body.images), deps.imageDeps) : [];
  let read: Extraction | null = null;
  if (images.length > 0) {
    const current = await getDraftForCaller(caller, body.draft_id);
    if (current.status !== "open") throw sbError.closed(current.status);
    await limitModelCalls(caller);
    read = await extractStoreDetails({ images }, model(deps));
  }
  const items = body.items;
  const view = await updateDraft(caller, body.draft_id, {
    expectedRevision: body.expected_revision,
    mutate: (d) => {
      let next = read ? mergeExtractionIntoDraft(d, read) : d;
      if (items) next = applyDraftPatch(next, { ops: [{ op: "add_items", items }] });
      return next;
    },
    source: images.length > 0 ? "image" : "add_products",
    addImages: images,
  });
  return draftResult(view);
}

/** Creates the demo store only if the owner approved exactly this revision on the approval screen. */
export async function confirmStoreDraftOp(caller: Caller, input: unknown) {
  requireScope(caller, SCOPE_DEMO_STORE_CREATE);
  const { draft_id, revision } = parse(confirmInputSchema, input);
  const r = await confirmDraft(caller, draft_id, revision);
  return {
    store_id: r.storeId,
    store_url: r.storeUrl,
    already_created: r.alreadyCommitted,
    left_out: r.skipped.map((s) => ({ name: s.name, reason: s.reason })),
    note: "This is a demo store: it cannot take orders or payments, is hidden from search, and expires unless the real owner claims it.",
  };
}

export async function discardStoreDraftOp(caller: Caller, input: unknown) {
  requireScope(caller, SCOPE_DEMO_STORE_CREATE);
  const { draft_id } = parse(z.object({ draft_id: draftIdSchema }).strict(), input);
  await discardDraft(caller, draft_id);
  return { discarded: true, draft_id };
}

export const markOutreachSentInputSchema = z.object({ draft_id: draftIdSchema }).strict();

/** A repeat within this window is the same message reported twice, not a follow-up. */
export const OUTREACH_REPEAT_WINDOW_MS = 10 * 60_000;

/**
 * Records in the demo-store pipeline (/admin/demo-stores) that a person messaged the prospect
 * about the store made from this draft: the first time it is the invite, later ones follow-ups.
 * The same `applyPipelineAction("sent")` the admin page's "Message on WhatsApp" calls; it sends
 * nothing. Only the draft's owner, only once it is a store.
 */
export async function markOutreachSentOp(caller: Caller, input: unknown, now: Date = new Date()) {
  requireScope(caller, SCOPE_DEMO_STORE_CREATE);
  const { draft_id } = parse(markOutreachSentInputSchema, input);
  const draft = await prisma.storeDraft.findFirst({
    where: { id: draft_id, ownerUserId: caller.userId },
    select: { id: true, status: true, committedVendorId: true },
  });
  if (!draft) throw sbError.notFound();
  if (draft.status !== "COMMITTED" || !draft.committedVendorId) {
    throw new StoreBuilderError(
      "invalid_input",
      409,
      "This draft is not a store yet, so there is nothing to record. Record a message only after confirm_store_draft has created the store and the user says they sent it.",
    );
  }
  const ref = draftExternalRef(draft.id);
  const vendorId = draft.committedVendorId;
  const pipelineOf = () =>
    prisma.demoPipeline.findUnique({
      where: { vendorId },
      select: { inviteSentAt: true, lastNudgeAt: true, nudgeCount: true, deletedAt: true },
    });

  const before = await pipelineOf();
  if (before?.deletedAt) throw sbError.notFound();
  const lastSend = before?.lastNudgeAt ?? before?.inviteSentAt ?? null;
  if (lastSend && now.getTime() - lastSend.getTime() < OUTREACH_REPEAT_WINDOW_MS) {
    return { recorded: "already_recorded" as const, sent_at: lastSend.toISOString() };
  }

  const actor = caller.apiKeyId ? `mcp:${caller.apiKeyId}` : `user:${caller.userId}`;
  try {
    await applyPipelineAction(ref, { action: "sent", opened: false }, actor, now);
  } catch (err) {
    if (err instanceof DemoStoreError && err.status === 404) throw sbError.notFound();
    throw err;
  }
  const after = await pipelineOf();
  const followUp = (after?.nudgeCount ?? 0) > (before?.nudgeCount ?? 0);
  return {
    recorded: followUp ? ("follow_up_sent" as const) : ("invite_sent" as const),
    sent_at: now.toISOString(),
    note: "Recorded in the outreach pipeline. Nothing was sent by the server.",
  };
}

// ─── Logo and banner ────────────────────────────────────────────────

export type StoreImageSlot = "logo" | "banner";

export const uploadStoreImageInputSchema = z
  .object({
    draft_id: draftIdSchema,
    image: imageInputSchema,
    expected_revision: revisionSchema.optional(),
  })
  .strict();

const IMAGE_EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

export type UploadStoreImageResult =
  | ({ applied_to: "draft"; slot: StoreImageSlot } & DraftResult)
  | { applied_to: "store"; slot: StoreImageSlot; draft_id: string; image_url: string; note: string };

/**
 * Sets the logo or banner of the caller's own draft or, once the draft is a store, of that demo store.
 * The image goes through the same intake as every Store Builder image (lib/store-builder/image.ts:
 * one image, JPEG/PNG/WebP by magic bytes, 4 MB, EXIF/GPS stripped, SSRF-safe https fetch) before
 * anything is stored.
 *  - Open draft: kept in the private draft store, set as logoImageId / bannerImageId, revision bumped
 *    (so any earlier approval no longer counts). It becomes the store's picture at confirm.
 *  - Committed draft whose store is still a demo: written to the store at once through the admin
 *    demo-store image path (lib/demo-store-image.ts: isDemo in the where, DemoAuditLog "image").
 *  - A claimed store belongs to the seller (409); a discarded or expired draft is closed.
 */
export async function uploadStoreImageOp(
  caller: Caller,
  slot: StoreImageSlot,
  input: unknown,
  deps: ServiceDeps = {},
): Promise<UploadStoreImageResult> {
  requireScope(caller, SCOPE_DEMO_STORE_CREATE);
  const body = parse(uploadStoreImageInputSchema, input);
  const draft = await prisma.storeDraft.findFirst({
    where: { id: body.draft_id, ownerUserId: caller.userId },
    select: { id: true, status: true, expiresAt: true, committedVendorId: true },
  });
  if (!draft) throw sbError.notFound();
  const status = derivedDraftStatus(draft);
  if (status !== "open" && !(status === "committed" && draft.committedVendorId)) throw sbError.closed(status);

  // Checked before anything is stored: never keep an image we reject.
  const [img] = await ingestImages(toImageInputs([body.image]), deps.imageDeps);
  if (!img) throw sbError.invalid("Send one image.");

  if (status === "open") {
    const view = await updateDraft(caller, draft.id, {
      expectedRevision: body.expected_revision,
      mutate: (d, { addedImageIds }) => {
        const id = addedImageIds[0] ?? null;
        return slot === "logo" ? { ...d, logoImageId: id } : { ...d, bannerImageId: id };
      },
      source: slot,
      addImages: [img],
    });
    return { applied_to: "draft", slot, ...draftResult(view) };
  }

  const ext = IMAGE_EXT[img.mime];
  if (!ext) throw sbError.invalid("Unsupported image type. Use JPEG, PNG or WebP.");
  const actor = caller.apiKeyId ? `mcp:${caller.apiKeyId}` : `user:${caller.userId}`;
  try {
    const { url } = await putDemoStoreImage(
      draftExternalRef(draft.id),
      slot,
      { body: Buffer.from(img.bytes), ext, contentType: img.mime },
      actor,
    );
    return {
      applied_to: "store",
      slot,
      draft_id: draft.id,
      image_url: url,
      note: `The store's ${slot} is changed now; the old one is deleted.`,
    };
  } catch (err) {
    if (err instanceof DemoStoreError) {
      if (err.status === 404) throw sbError.notFound();
      if (err.status === 409) {
        throw new StoreBuilderError(
          "draft_closed",
          409,
          `This store has been claimed: it belongs to the seller now, who changes the ${slot} in Settings.`,
        );
      }
      if (err.status === 503) {
        throw new StoreBuilderError("not_configured", 503, "Store image uploads are not configured: set BLOB_READ_WRITE_TOKEN.");
      }
    }
    throw err;
  }
}

// ─── Outreach pipeline (read) ───────────────────────────────────────

export const listPipelineInputSchema = z
  .object({ scope: z.enum(["mine", "all"]).optional() })
  .strict();

/** The Today queue, follow-ups due and every store's status, as the admin pages derive them. Read-only. */
export async function listPipelineOp(caller: Caller, input: unknown, now: Date = new Date()): Promise<PipelineReport> {
  requireScope(caller, SCOPE_DEMO_STORE_CREATE);
  const body = parse(listPipelineInputSchema, input ?? {});
  return loadPipelineReport(caller, body.scope ?? "mine", now);
}
