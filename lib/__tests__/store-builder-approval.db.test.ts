/**
 * Store builder — drafts, owner approval, commit and retention against a real Postgres.
 * Runs only with DROPS_DB_TEST=1 against a THROWAWAY database (never production); recipe in
 * lib/__tests__/drops.db.test.ts, or `npm run test:drops:db`.
 *
 * The core rule under test: an agent holding only its API key can never create a store
 * without an approval recorded by the draft's owner (approveRequest, called only by the
 * signed-in approval screen), bound to that owner, that key, that draft and that revision.
 *
 * Stubs owned by other modules (draft-map, commit-map, image store, quota) are mocked here.
 */
import { randomBytes } from "node:crypto";

import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { Caller, StoreDraftData } from "@/lib/store-builder/types";

const ENABLED = process.env.DROPS_DB_TEST === "1";

const mem = vi.hoisted(() => {
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  return { blobs: new Map<string, { bytes: Uint8Array; mime: string }>(), deleted: [] as string[], n: 0, publicPuts: [] as string[] };
});

vi.mock("@/lib/store-builder/image-store-server", () => ({
  putDraftImage: vi.fn(async (draftId: string, img: { bytes: Uint8Array; mime: string }) => {
    const blobUrl = `mem://draft/${draftId}/${++mem.n}`;
    mem.blobs.set(blobUrl, { bytes: img.bytes, mime: img.mime });
    return { blobUrl };
  }),
  readDraftImage: vi.fn(async (url: string) => mem.blobs.get(url) ?? null),
  deleteDraftImageBlobs: vi.fn(async (urls: string[]) => {
    for (const u of urls) {
      mem.blobs.delete(u);
      mem.deleted.push(u);
    }
  }),
}));

vi.mock("@/lib/store-builder/quota-server", () => ({
  assertDraftQuota: vi.fn(async () => undefined),
  assertStoreQuota: vi.fn(async () => undefined),
}));

vi.mock("@vercel/blob", () => ({
  put: vi.fn(async (path: string) => {
    mem.publicPuts.push(path);
    return { url: `https://public.blob.test/${path}` };
  }),
  del: vi.fn(async () => undefined),
}));

vi.mock("@/lib/store-builder/draft-map", () => ({
  openQuestions: vi.fn(() => []),
  draftSummary: vi.fn((d: StoreDraftData, meta: { draftId: string; revision: number; status: string; previewUrl: string | null; expiresAt: Date }) => ({
    draftId: meta.draftId,
    revision: meta.revision,
    status: meta.status,
    storeName: d.profile.name.value,
    category: d.profile.category.value,
    openQuestions: [],
    itemCount: d.items.length,
    itemsWithoutPrice: d.items.filter((i) => i.pricePaise.value === null).length,
    text: "summary",
    previewUrl: meta.previewUrl,
    expiresAt: meta.expiresAt.toISOString(),
  })),
  extractionToDraft: vi.fn(),
  mergeExtractionIntoDraft: vi.fn(),
}));

vi.mock("@/lib/store-builder/commit-map", () => ({
  draftToCommitPlan: vi.fn((d: StoreDraftData, draftId: string) => {
    const priced = d.items.filter((i) => !i.placeholder && i.pricePaise.value !== null);
    const itemImageIds: Record<string, string> = {};
    for (const i of priced) if (i.imageId && i.name.value) itemImageIds[i.name.value] = i.imageId;
    return {
      input: {
        external_ref: `sb-${draftId}`,
        profile: {
          name: d.profile.name.value ?? "Unnamed",
          category: d.profile.category.value ?? "general",
          languages: ["en"],
          fulfilment: "pickup",
          delivery_fee_paise: 0,
        },
        items: priced.map((i) => ({ name: i.name.value!, price_paise: i.pricePaise.value! })),
        sample_orders: [],
      },
      skipped: d.items
        .filter((i) => i.placeholder || i.pricePaise.value === null)
        .map((i) => ({ key: i.key, name: i.name.value ?? i.key, reason: i.placeholder ? "placeholder" : "no_price" })),
      images: { logoImageId: d.logoImageId, bannerImageId: d.bannerImageId, itemImageIds },
    };
  }),
}));

const TAG = randomBytes(4).toString("hex");
const HOUR = 60 * 60 * 1000;

const f = <T,>(value: T | null, source: "text" | "placeholder" | "user" = "text") => ({ value, confidence: 0.9, source });

function draftData(name: string, extra: Partial<StoreDraftData> = {}): StoreDraftData {
  return {
    schemaVersion: 1,
    profile: {
      name: f(name),
      category: f("home_bakery" as const),
      tagline: f("Fresh every morning"),
      area: f("Kondapur"),
      phone: f("+919876543210"),
      instagram: f("sbtestbakery"),
      whatsapp: f("+919876543210"),
      languages: ["en"],
      fulfilment: "pickup",
      theme: f("green" as const),
      cutoffHint: f(null),
    },
    items: [
      { key: "i1", name: f("Samosa"), description: f(null), pricePaise: f(2000), unit: f(null), category: f("Snacks"), variants: [], imageId: null, placeholder: false },
      { key: "i2", name: f("Chai"), description: f(null), pricePaise: f(null), unit: f(null), category: f("Drinks"), variants: [], imageId: null, placeholder: false },
      { key: "i3", name: f("Sample cake", "placeholder"), description: f(null), pricePaise: f(null), unit: f(null), category: f(null), variants: [], imageId: null, placeholder: true },
    ],
    nextItemNo: 4,
    brandColours: [],
    logoImageId: null,
    bannerImageId: null,
    crops: [],
    notes: [],
    ...extra,
  };
}

const png = (seed: number) => ({
  bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, seed]),
  mime: "image/png" as const,
  sha256: seed.toString(16).padStart(64, "0"),
  width: 10,
  height: 10,
});

describe.skipIf(!ENABLED)("store builder — approval gate, drafts, commit, retention (DB)", () => {
  let prisma: PrismaClient;
  let drafts: typeof import("@/lib/store-builder/drafts-server");
  let approvals: typeof import("@/lib/store-builder/approvals-server");
  let commit: typeof import("@/lib/store-builder/commit-server");
  let retention: typeof import("@/lib/retention-server");
  let errors: typeof import("@/lib/store-builder/errors");

  let ownerId = "";
  let otherId = "";
  let k1: Caller;
  let k2: Caller;
  let otherKey: Caller;
  let web: Caller;
  const userIds: string[] = [];

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("store-builder-approval.db.test refuses to run against a non-local DATABASE_URL");
    }
    process.env.DEMO_OWNER_EMAIL ??= "demo-owner@example.com";
    process.env.BLOB_READ_WRITE_TOKEN = "test-public-blob-token";
    ({ prisma } = await import("@/lib/prisma"));
    drafts = await import("@/lib/store-builder/drafts-server");
    approvals = await import("@/lib/store-builder/approvals-server");
    commit = await import("@/lib/store-builder/commit-server");
    retention = await import("@/lib/retention-server");
    errors = await import("@/lib/store-builder/errors");

    const owner = await prisma.user.create({ data: { email: `sb-owner-${TAG}@example.test`, name: "Owner" } });
    const other = await prisma.user.create({ data: { email: `sb-other-${TAG}@example.test`, name: "Other" } });
    ownerId = owner.id;
    otherId = other.id;
    userIds.push(owner.id, other.id);
    const key = (userId: string, name: string) =>
      prisma.mcpApiKey.create({
        data: { userId, name, keyHash: randomBytes(32).toString("hex"), keyPrefix: "awzk_test" },
        select: { id: true },
      });
    const [a1, a2, b1] = await Promise.all([key(ownerId, "Claude"), key(ownerId, "Other bot"), key(otherId, "B bot")]);
    const scopes = ["demo_store:create"];
    k1 = { userId: ownerId, apiKeyId: a1.id, scopes, channel: "mcp" };
    k2 = { userId: ownerId, apiKeyId: a2.id, scopes, channel: "mcp" };
    otherKey = { userId: otherId, apiKeyId: b1.id, scopes, channel: "mcp" };
    web = { userId: ownerId, apiKeyId: null, scopes, channel: "web_chat" };
  });

  afterAll(async () => {
    if (!prisma) return;
    const rows = await prisma.storeDraft.findMany({ where: { ownerUserId: { in: userIds } }, select: { id: true } });
    const refs = rows.map((r) => `sb-${r.id}`);
    const vendors = await prisma.vendor.findMany({
      where: { OR: [{ demoExternalRef: { in: refs } }, { demoExternalRef: { startsWith: `sb-d` }, name: { contains: TAG } }] },
      select: { id: true, demoExternalRef: true },
    });
    const ids = vendors.map((v) => v.id);
    await prisma.receipt.deleteMany({ where: { vendorId: { in: ids } } });
    await prisma.transaction.deleteMany({ where: { vendorId: { in: ids } } });
    await prisma.vendor.deleteMany({ where: { id: { in: ids } } });
    await prisma.demoAuditLog.deleteMany({ where: { externalRef: { in: [...refs, ...vendors.map((v) => v.demoExternalRef ?? "")] } } });
    await prisma.storeDraft.deleteMany({ where: { ownerUserId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  // ─── helpers ───────────────────────────────────────────────────────

  const requestIdOf = (approvalUrl: string) => approvalUrl.split("/approve/")[1]!;
  const paramOf = (previewUrl: string) => previewUrl.split("/preview/")[1]!;

  async function newDraft(caller: Caller = k1, name = `SB Bakery ${TAG}`) {
    return drafts.createDraft(caller, draftData(name), { source: "create" });
  }

  async function approveAsOwner(caller: Caller, draftId: string, reviewer = ownerId) {
    const req = await approvals.requestApproval(caller, draftId);
    const outcome = await approvals.approveRequest(reviewer, requestIdOf(req.approvalUrl), { channel: "web", revision: req.revision });
    return { req, outcome };
  }

  async function expectCode(p: Promise<unknown>, code: string) {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(errors.StoreBuilderError);
    expect((err as InstanceType<typeof errors.StoreBuilderError>).code).toBe(code);
    return err as InstanceType<typeof errors.StoreBuilderError>;
  }

  async function vendorCount(draftId: string) {
    return prisma.vendor.count({ where: { demoExternalRef: `sb-${draftId}` } });
  }

  // ─── the approval gap ─────────────────────────────────────────────

  it("confirm with no approval fails and creates nothing", async () => {
    const d = await newDraft();
    const err = await expectCode(commit.confirmDraft(k1, d.id, 1), "approval_required");
    expect(err.status).toBe(403);
    expect(err.message).toContain("request_store_approval");
    expect(await vendorCount(d.id)).toBe(0);
  });

  it("a pending request alone does not let confirm through", async () => {
    const d = await newDraft();
    const req = await approvals.requestApproval(k1, d.id);
    expect(req.revision).toBe(1);
    expect(req.approvalUrl).toMatch(/\/approve\/[a-z0-9]+$/);
    // Asking again for the same revision and key reuses the pending request.
    expect((await approvals.requestApproval(k1, d.id)).approvalUrl).toBe(req.approvalUrl);
    await expectCode(commit.confirmDraft(k1, d.id, 1), "approval_required");
    expect(await vendorCount(d.id)).toBe(0);
  });

  it("get and list never return anything approval-like", async () => {
    const d = await newDraft();
    const { req } = await approveAsOwner(k1, d.id);
    const view = await drafts.getDraftForCaller(k1, d.id);
    const list = await drafts.listDraftsForCaller(k1);
    for (const out of [JSON.stringify(view), JSON.stringify(list)]) {
      expect(out.toLowerCase()).not.toContain("approv");
      expect(out).not.toContain(requestIdOf(req.approvalUrl));
      expect(out).not.toContain("mem://");
      expect(out).not.toContain("previewNonce");
    }
    expect(Object.keys(view).sort()).toEqual(
      ["channel", "committedAt", "committedVendorId", "createdAt", "data", "expiresAt", "id", "images", "previewUrl", "revision", "status", "updatedAt"].sort(),
    );
  });

  it("an approval by anyone but the owner is not_found, and confirm still fails", async () => {
    const d = await newDraft();
    const req = await approvals.requestApproval(k1, d.id);
    const id = requestIdOf(req.approvalUrl);
    expect(await approvals.loadApprovalForReview(otherId, id)).toBeNull();
    expect(await approvals.approveRequest(otherId, id, { channel: "web", revision: 1 })).toEqual({ kind: "not_found" });
    expect(await approvals.approveRequest("", id, { channel: "web", revision: 1 })).toEqual({ kind: "not_found" });
    await expectCode(commit.confirmDraft(k1, d.id, 1), "approval_required");
    // Another user's key cannot see, request or confirm the draft at all.
    await expectCode(drafts.getDraftForCaller(otherKey, d.id), "not_found");
    await expectCode(approvals.requestApproval(otherKey, d.id), "not_found");
    await expectCode(commit.confirmDraft(otherKey, d.id, 1), "not_found");
    // The owner sees the review.
    const review = await approvals.loadApprovalForReview(ownerId, id);
    expect(review?.state).toBe("pending");
    expect(review?.itemsWithoutPrice.map((i) => i.name)).toEqual(["Chai"]);
  });

  it("an edit after approval makes it stale: confirm(N) → revision_mismatch, confirm(N+1) → approval_required", async () => {
    const d = await newDraft();
    const { outcome } = await approveAsOwner(k1, d.id);
    expect(outcome.kind).toBe("approved");
    const edited = await drafts.updateDraft(k1, d.id, {
      expectedRevision: 1,
      source: "patch",
      note: "price",
      mutate: (x) => ({ ...x, items: x.items.map((i) => (i.key === "i2" ? { ...i, pricePaise: f(1500, "user") } : i)) }),
    });
    expect(edited.revision).toBe(2);
    const err = await expectCode(commit.confirmDraft(k1, d.id, 1), "revision_mismatch");
    expect(err.details).toEqual({ currentRevision: 2 });
    await expectCode(commit.confirmDraft(k1, d.id, 2), "approval_required");
    expect(await vendorCount(d.id)).toBe(0);
  });

  it("the approval screen can approve the CURRENT revision of a stale request, bound to the same key", async () => {
    const d = await newDraft();
    const req = await approvals.requestApproval(k1, d.id);
    const id = requestIdOf(req.approvalUrl);
    await drafts.updateDraft(k1, d.id, { source: "patch", mutate: (x) => ({ ...x, notes: ["x"] }) });
    // The form still carries revision 1: refused, told about revision 2.
    expect(await approvals.approveRequest(ownerId, id, { channel: "web", revision: 1 })).toEqual({ kind: "stale_revision", currentRevision: 2 });
    expect((await approvals.loadApprovalForReview(ownerId, id))?.state).toBe("stale_revision");
    const ok = await approvals.approveRequest(ownerId, id, { channel: "web", revision: 2 });
    expect(ok.kind).toBe("approved");
    expect((await approvals.loadApprovalForReview(ownerId, id))?.state).toBe("approved");
    await expectCode(commit.confirmDraft(k2, d.id, 2), "approval_required");
    const store = await commit.confirmDraft(k1, d.id, 2);
    expect(store.storeId).toBeTruthy();
  });

  it("an expired approval fails with an actionable message", async () => {
    const d = await newDraft();
    await approveAsOwner(k1, d.id);
    await prisma.storeDraftApproval.updateMany({ where: { draftId: d.id }, data: { approvalExpiresAt: new Date(Date.now() - 60_000) } });
    const err = await expectCode(commit.confirmDraft(k1, d.id, 1), "approval_required");
    expect(err.message).toContain("expired");
    expect(await vendorCount(d.id)).toBe(0);
  });

  it("an expired approval request cannot be approved", async () => {
    const d = await newDraft();
    const req = await approvals.requestApproval(k1, d.id);
    await prisma.storeDraftApproval.updateMany({ where: { draftId: d.id }, data: { requestExpiresAt: new Date(Date.now() - 1000) } });
    expect(await approvals.approveRequest(ownerId, requestIdOf(req.approvalUrl), { channel: "web", revision: 1 })).toEqual({ kind: "expired" });
    await expectCode(commit.confirmDraft(k1, d.id, 1), "approval_required");
  });

  it("a used approval cannot be reused for another draft or revision", async () => {
    const a = await newDraft();
    const b = await newDraft();
    await approveAsOwner(k1, a.id);
    await commit.confirmDraft(k1, a.id, 1);
    expect((await prisma.storeDraftApproval.findFirst({ where: { draftId: a.id } }))?.status).toBe("USED");
    await expectCode(commit.confirmDraft(k1, b.id, 1), "approval_required");
    expect(await vendorCount(b.id)).toBe(0);
  });

  it("an approval requested with key K1 is not consumed by K2, another user's key or a keyless caller", async () => {
    const d = await newDraft();
    await approveAsOwner(k1, d.id);
    await expectCode(commit.confirmDraft(k2, d.id, 1), "approval_required");
    await expectCode(commit.confirmDraft(web, d.id, 1), "approval_required");
    await expectCode(commit.confirmDraft(otherKey, d.id, 1), "not_found");
    expect(await vendorCount(d.id)).toBe(0);
    expect((await commit.confirmDraft(k1, d.id, 1)).storeId).toBeTruthy();
  });

  it("a keyless (signed-in chat) approval matches only a keyless caller", async () => {
    const d = await newDraft(web);
    await approveAsOwner(web, d.id);
    await expectCode(commit.confirmDraft(k1, d.id, 1), "approval_required");
    expect((await commit.confirmDraft(web, d.id, 1)).storeId).toBeTruthy();
  });

  it("a caller without the scope is refused everywhere", async () => {
    const d = await newDraft();
    const noScope: Caller = { ...k1, scopes: [] };
    await expectCode(drafts.getDraftForCaller(noScope, d.id), "forbidden_scope");
    await expectCode(drafts.listDraftsForCaller(noScope), "forbidden_scope");
    await expectCode(approvals.requestApproval(noScope, d.id), "forbidden_scope");
    await expectCode(commit.confirmDraft(noScope, d.id, 1), "forbidden_scope");
  });

  it("a valid approval → one demo store with an expiry; a second confirm returns the same store", async () => {
    const d = await newDraft();
    await approveAsOwner(k1, d.id);
    const first = await commit.confirmDraft(k1, d.id, 1);
    expect(first.alreadyCommitted).toBe(false);
    expect(first.skipped.map((s) => s.name).sort()).toEqual(["Chai", "Sample cake"]);
    const v = await prisma.vendor.findUnique({
      where: { id: first.storeId },
      select: { isDemo: true, demoExpiresAt: true, demoExternalRef: true, slug: true, menuItems: { select: { name: true } } },
    });
    expect(v?.isDemo).toBe(true);
    expect(v?.demoExpiresAt?.getTime()).toBeGreaterThan(Date.now() + 13 * 24 * HOUR);
    expect(v?.demoExternalRef).toBe(`sb-${d.id}`);
    expect(v?.menuItems.map((m) => m.name)).toEqual(["Samosa"]);
    expect(first.storeUrl).toContain(`/s/${v?.slug}`);

    const row = await prisma.storeDraft.findUnique({ where: { id: d.id } });
    expect(row?.status).toBe("COMMITTED");
    expect(row?.committedVendorId).toBe(first.storeId);

    // Idempotent: the same store, for any revision value, only for the owner.
    const again = await commit.confirmDraft(k1, d.id, 7);
    expect(again.storeId).toBe(first.storeId);
    expect(again.alreadyCommitted).toBe(true);
    await expectCode(commit.confirmDraft(otherKey, d.id, 1), "not_found");
    expect(await vendorCount(d.id)).toBe(1);
    // A committed draft takes no more edits.
    await expectCode(drafts.updateDraft(k1, d.id, { source: "patch", mutate: (x) => x }), "draft_closed");
  });

  it("two concurrent confirms make exactly one store", async () => {
    const d = await newDraft();
    await approveAsOwner(k1, d.id);
    const [a, b] = await Promise.all([commit.confirmDraft(k1, d.id, 1), commit.confirmDraft(k1, d.id, 1)]);
    expect(a.storeId).toBe(b.storeId);
    expect(await vendorCount(d.id)).toBe(1);
    expect([a.alreadyCommitted, b.alreadyCommitted].filter(Boolean).length).toBe(1);
  });

  it("promotes the logo and item photos to public store paths and deletes the draft images", async () => {
    const d = await drafts.createDraft(
      k1,
      (ids) => {
        const base = draftData(`SB Photos ${TAG}`);
        return { ...base, logoImageId: ids[0]!, items: base.items.map((i) => (i.key === "i1" ? { ...i, imageId: ids[1]! } : i)) };
      },
      { source: "create", images: [png(1), png(2)] },
    );
    expect(d.images).toHaveLength(2);
    await approveAsOwner(k1, d.id);
    const store = await commit.confirmDraft(k1, d.id, 1);
    const v = await prisma.vendor.findUnique({ where: { id: store.storeId }, select: { logoUrl: true, menuItems: { select: { imageUrl: true } } } });
    expect(v?.logoUrl).toContain(`store/${store.storeId}/logo.png`);
    expect(v?.menuItems[0]?.imageUrl).toContain(`menu/${store.storeId}/`);
    expect(await prisma.storeDraftImage.count({ where: { draftId: d.id } })).toBe(0);
  });

  // ─── drafts ───────────────────────────────────────────────────────

  it("survives a restart: a fresh Prisma client reads the draft and its history back", async () => {
    const d = await newDraft();
    await drafts.updateDraft(k1, d.id, { source: "patch", note: "n", mutate: (x) => ({ ...x, notes: ["edited"] }) });
    const fresh = new PrismaClient();
    try {
      const row = await fresh.storeDraft.findUnique({ where: { id: d.id }, include: { revisions: { orderBy: { revision: "asc" } } } });
      expect(row?.revision).toBe(2);
      expect((row?.draft as unknown as StoreDraftData).notes).toEqual(["edited"]);
      expect(row?.revisions.map((r) => r.revision)).toEqual([1, 2]);
    } finally {
      await fresh.$disconnect();
    }
  });

  it("optimistic concurrency: a stale expectedRevision is a revision_mismatch with the current revision", async () => {
    const d = await newDraft();
    await drafts.updateDraft(k1, d.id, { expectedRevision: 1, source: "patch", mutate: (x) => x });
    const err = await expectCode(drafts.updateDraft(k1, d.id, { expectedRevision: 1, source: "patch", mutate: (x) => x }), "revision_mismatch");
    expect(err.status).toBe(409);
    expect(err.details).toEqual({ currentRevision: 2 });
    // Two racing edits from the same revision: one wins, one is a mismatch.
    const results = await Promise.allSettled([
      drafts.updateDraft(k1, d.id, { expectedRevision: 2, source: "patch", mutate: (x) => ({ ...x, notes: ["a"] }) }),
      drafts.updateDraft(k1, d.id, { expectedRevision: 2, source: "patch", mutate: (x) => ({ ...x, notes: ["b"] }) }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await drafts.getDraftForCaller(k1, d.id)).revision).toBe(3);
  });

  it("refuses an image reference that is not the draft's own", async () => {
    await expectCode(
      drafts.createDraft(k1, { ...draftData(`SB Bad ${TAG}`), logoImageId: "dforeignimage000000000000" }, { source: "create" }),
      "invalid_input",
    );
  });

  it("expires: status expired, edits and approvals refused, preview 404", async () => {
    const d = await newDraft();
    const param = paramOf(d.previewUrl!);
    expect(await drafts.loadDraftForPreview(param)).not.toBeNull();
    expect(await drafts.loadDraftForPreview(param.replace(/.$/, (c) => (c === "A" ? "B" : "A")))).toBeNull();
    await prisma.storeDraft.update({ where: { id: d.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const view = await drafts.getDraftForCaller(k1, d.id);
    expect(view.status).toBe("expired");
    expect(view.previewUrl).toBeNull();
    expect((await drafts.listDraftsForCaller(k1)).find((x) => x.id === d.id)?.status).toBe("expired");
    await expectCode(drafts.updateDraft(k1, d.id, { source: "patch", mutate: (x) => x }), "draft_closed");
    await expectCode(approvals.requestApproval(k1, d.id), "draft_closed");
    await expectCode(commit.confirmDraft(k1, d.id, 1), "draft_closed");
    expect(await drafts.loadDraftForPreview(param)).toBeNull();
  });

  it("discard scrubs contact fields everywhere, deletes images and kills the preview link", async () => {
    const d = await drafts.createDraft(k1, draftData(`SB Discard ${TAG}`), { source: "create", images: [png(3)] });
    const blob = [...mem.blobs.keys()].find((k) => k.includes(d.id))!;
    await drafts.updateDraft(k1, d.id, { source: "patch", mutate: (x) => ({ ...x, notes: ["v2"] }) });
    const param = paramOf(d.previewUrl!);
    const imageId = d.images[0]!.id;
    expect(await drafts.loadDraftImageForPreview(param, imageId)).not.toBeNull();
    expect(await drafts.loadDraftImageForPreview(param, "dnotthisdraftsimage000000")).toBeNull();

    await drafts.discardDraft(k1, d.id);
    const row = await prisma.storeDraft.findUnique({ where: { id: d.id }, include: { revisions: true, images: true } });
    expect(row?.status).toBe("DISCARDED");
    for (const json of [row!.draft, ...row!.revisions.map((r) => r.data)]) {
      const p = (json as unknown as StoreDraftData).profile;
      expect(p.phone.value).toBeNull();
      expect(p.whatsapp.value).toBeNull();
      expect(p.instagram.value).toBeNull();
      expect(JSON.stringify(json)).not.toContain("9876543210");
    }
    expect(row?.images).toHaveLength(0);
    expect(mem.blobs.has(blob)).toBe(false);
    expect(await drafts.loadDraftForPreview(param)).toBeNull();
    expect(await drafts.loadDraftImageForPreview(param, imageId)).toBeNull();
    await expectCode(drafts.updateDraft(k1, d.id, { source: "patch", mutate: (x) => x }), "draft_closed");
    await expectCode(drafts.discardDraft(otherKey, d.id), "not_found");
  });

  it("lists only the caller's own drafts, newest first", async () => {
    const mine = await newDraft();
    const theirs = await newDraft(otherKey, `SB Theirs ${TAG}`);
    const list = await drafts.listDraftsForCaller(k1);
    expect(list.some((x) => x.id === theirs.id)).toBe(false);
    expect(list[0]?.id).toBe(mine.id);
    const times = list.map((x) => x.createdAt.getTime());
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });

  // ─── retention ────────────────────────────────────────────────────

  it("retention deletes expired drafts (with images), expired demo stores and stale approvals; idempotent", async () => {
    const old = await drafts.createDraft(k1, draftData(`SB Old ${TAG}`), { source: "create", images: [png(4)] });
    const oldBlob = [...mem.blobs.keys()].find((k) => k.includes(old.id))!;
    const live = await newDraft();
    const pending = await approvals.requestApproval(k1, live.id);
    await prisma.storeDraftApproval.updateMany({
      where: { id: requestIdOf(pending.approvalUrl) },
      data: { requestExpiresAt: new Date(Date.now() - 1000) },
    });
    await prisma.storeDraft.update({ where: { id: old.id }, data: { expiresAt: new Date(Date.now() - 1000) } });

    const committed = await newDraft();
    await approveAsOwner(k1, committed.id);
    const store = await commit.confirmDraft(k1, committed.id, 1);
    await prisma.vendor.update({ where: { id: store.storeId }, data: { demoExpiresAt: new Date(Date.now() - 1000) } });

    const result = await retention.runRetention("admin");
    expect(result.storeDraftsDeleted).toBeGreaterThanOrEqual(1);
    expect(result.demoStoresDeleted).toBeGreaterThanOrEqual(1);
    expect(result.storeApprovalsDeleted).toBeGreaterThanOrEqual(1);
    expect(await prisma.storeDraft.findUnique({ where: { id: old.id } })).toBeNull();
    expect(mem.blobs.has(oldBlob)).toBe(false);
    expect(await prisma.storeDraft.findUnique({ where: { id: live.id } })).not.toBeNull();
    expect(await prisma.vendor.findUnique({ where: { id: store.storeId } })).toBeNull();
    expect(await prisma.storeDraftApproval.findUnique({ where: { id: requestIdOf(pending.approvalUrl) } })).toBeNull();

    const again = await retention.runStoreBuilderRetention(new Date());
    expect(again).toEqual({ storeDraftsDeleted: 0, demoStoresDeleted: 0, storeApprovalsDeleted: 0 });
  });
});
