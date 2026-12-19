/**
 * Store-builder MCP — end to end against a real Postgres, through the HTTP route handler
 * (lib/store-builder/mcp/http.ts, what app/api/mcp/route.ts calls) with real API keys.
 * Runs only with DROPS_DB_TEST=1 against a THROWAWAY database (never production):
 *
 *   DATABASE_URL=postgresql://ci@localhost:5433/awz_f DIRECT_URL=$DATABASE_URL DROPS_DB_TEST=1 \
 *   AUTH_SECRET=<32+ chars> npx vitest run lib/__tests__/store-builder-mcp.db.test.ts
 *
 * The model is a fake (ServiceDeps.model) and draft images live in memory (no Blob calls).
 *
 * The approval itself is recorded by calling approveRequest directly AS THE OWNER. In the
 * product only the signed-in approval screen (/approve/<id>, a browser session) calls it; no
 * MCP tool can. Here that call stands in for the owner pressing Approve on that screen.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { ModelClient } from "@/lib/store-builder/types";

const ENABLED = process.env.DROPS_DB_TEST === "1";

const mem = vi.hoisted(() => {
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.MCP_ALLOWED_ORIGINS;
  process.env.STORE_BUILDER_DAILY_DRAFT_CAP = "500";
  process.env.STORE_BUILDER_DAILY_STORE_CAP = "200";
  return { blobs: new Map<string, { bytes: Uint8Array; mime: string }>(), n: 0 };
});

vi.mock("@/lib/store-builder/image-store-server", () => ({
  putDraftImage: vi.fn(async (draftId: string, img: { bytes: Uint8Array; mime: string }) => {
    const blobUrl = `mem://draft/${draftId}/${++mem.n}`;
    mem.blobs.set(blobUrl, { bytes: img.bytes, mime: img.mime });
    return { blobUrl };
  }),
  readDraftImage: vi.fn(async (url: string) => mem.blobs.get(url) ?? null),
  deleteDraftImageBlobs: vi.fn(async (urls: string[]) => {
    for (const u of urls) mem.blobs.delete(u);
  }),
}));

vi.mock("@vercel/blob", () => ({
  put: vi.fn(async (p: string) => ({ url: `https://public.blob.test/${p}` })),
  del: vi.fn(async () => undefined),
}));

const TAG = randomBytes(4).toString("hex");
const BASE = "http://localhost:3000";
const STORE_NAME = `MCP Bakery ${TAG}`;

// ─── fake model ────────────────────────────────────────────────────

const fv = (value: unknown, source = "image", confidence = 0.9, extra: Record<string, unknown> = {}) => ({ value, source, confidence, ...extra });
const nul = (extra: Record<string, unknown> = {}) => ({ value: null, source: "inferred", confidence: 0, ...extra });
const rawItem = (name: string, price: number | null) => ({
  name: fv(name),
  description: nul(),
  price: price === null ? nul() : fv(price),
  unit: nul(),
  category: fv("Bakes"),
  variants: [],
  sourceImageIndex: 0,
});

const extractionOutput = {
  business: {
    name: fv(STORE_NAME),
    category: fv("home_bakery", "image", 0.9),
    tagline: nul(),
    area: fv("Baner, Pune"),
    phone: nul({ owner: "unsure" }),
    instagram: nul({ owner: "unsure" }),
    whatsapp: nul({ owner: "unsure" }),
    languageHint: nul(),
  },
  items: [rawItem("Brownie Box", 600), rawItem("Chocolate Truffle Cake", null)],
  cutoffHints: [],
  brandColours: [],
  crops: [],
  images: [{ index: 0, usable: true, kind: "product_photo", reason: null }],
  otherPeoplesDataSeen: false,
  notes: [],
};

const fakeModel: ModelClient & { calls: string[] } = {
  calls: [],
  async callTool(args) {
    this.calls.push(args.tool.name);
    if (args.tool.name === "record_store_details") return extractionOutput;
    if (args.tool.name === "propose_draft_changes") {
      return { ops: [{ op: "set_item", match: "Chocolate Truffle Cake", item: { priceRupees: 900 } }], cannotApply: null };
    }
    throw new Error(`unexpected tool ${args.tool.name}`);
  },
};

describe.skipIf(!ENABLED)("store-builder MCP — end to end and the approval gap (DB)", () => {
  let prisma: PrismaClient;
  let http: typeof import("@/lib/store-builder/mcp/http");
  let approvals: typeof import("@/lib/store-builder/approvals-server");
  let keys: typeof import("@/lib/store-builder/api-keys-server");

  let ownerId = "";
  let otherId = "";
  let k1 = ""; // owner's key (the agent)
  let k2 = ""; // owner's second key
  let kb = ""; // another user's key (another tenant)
  let kRevoked = "";
  const userIds: string[] = [];
  const photo = readFileSync(path.join(__dirname, "../../tests/store-builder/images/03-product-photo.jpg")).toString("base64");

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("store-builder-mcp.db.test refuses to run against a non-local DATABASE_URL");
    }
    process.env.DEMO_OWNER_EMAIL ??= "demo-owner@example.com";
    process.env.AUTH_URL = BASE;
    ({ prisma } = await import("@/lib/prisma"));
    http = await import("@/lib/store-builder/mcp/http");
    approvals = await import("@/lib/store-builder/approvals-server");
    keys = await import("@/lib/store-builder/api-keys-server");

    const owner = await prisma.user.create({ data: { email: `sb-mcp-owner-${TAG}@example.test`, name: "Owner", role: "SALES" } });
    const other = await prisma.user.create({ data: { email: `sb-mcp-other-${TAG}@example.test`, name: "Other", role: "SALES" } });
    ownerId = owner.id;
    otherId = other.id;
    userIds.push(owner.id, other.id);
    const ownerViewer = { id: owner.id, role: owner.role };
    k1 = (await keys.createApiKey(ownerViewer, "Claude")).key;
    k2 = (await keys.createApiKey(ownerViewer, "Second bot")).key;
    const rev = await keys.createApiKey(ownerViewer, "Old bot");
    kRevoked = rev.key;
    await keys.revokeApiKey(ownerViewer, rev.summary.id);
    kb = (await keys.createApiKey({ id: other.id, role: other.role }, "B bot")).key;
  });

  afterAll(async () => {
    if (!prisma) return;
    const rows = await prisma.storeDraft.findMany({ where: { ownerUserId: { in: userIds } }, select: { id: true } });
    const refs = rows.map((r) => `sb-${r.id.toLowerCase()}`);
    const vendors = await prisma.vendor.findMany({ where: { demoExternalRef: { in: refs } }, select: { id: true } });
    const ids = vendors.map((v) => v.id);
    await prisma.receipt.deleteMany({ where: { vendorId: { in: ids } } });
    await prisma.transaction.deleteMany({ where: { vendorId: { in: ids } } });
    await prisma.vendor.deleteMany({ where: { id: { in: ids } } });
    await prisma.demoAuditLog.deleteMany({ where: { externalRef: { in: refs } } });
    await prisma.storeDraft.deleteMany({ where: { ownerUserId: { in: userIds } } });
    await prisma.mcpApiKey.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  // ─── helpers ───────────────────────────────────────────────────────

  let rpcId = 0;
  function post(key: string | null, body: unknown, headers: Record<string, string> = {}): Request {
    return new Request(`${BASE}/api/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(key ? { authorization: `Bearer ${key}` } : {}),
        ...headers,
      },
      body: JSON.stringify(body),
    });
  }

  type ToolOut = { ok: boolean; data: Record<string, unknown>; raw: string };

  /** Every tool result text seen in this file, scanned for approval ids at the end. */
  const seen: { tool: string; raw: string }[] = [];

  async function call(key: string, tool: string, args: Record<string, unknown> = {}): Promise<ToolOut> {
    const res = await http.handleMcpHttpRequest(post(key, { jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name: tool, arguments: args } }), {
      deps: { model: fakeModel },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } };
    const raw = json.result.content[0]!.text;
    seen.push({ tool, raw });
    return { ok: !json.result.isError, data: JSON.parse(raw) as Record<string, unknown>, raw };
  }

  async function expectErr(p: Promise<ToolOut>, code: string): Promise<ToolOut> {
    const r = await p;
    expect(r.ok, r.raw).toBe(false);
    expect(r.data.error).toBe(code);
    return r;
  }

  async function newDraft(key = k1): Promise<{ id: string; revision: number }> {
    const r = await call(key, "create_store_draft", { images: [{ base64: photo }] });
    expect(r.ok, r.raw).toBe(true);
    return { id: r.data.draft_id as string, revision: r.data.revision as number };
  }

  const requestIdOf = (approvalUrl: string) => approvalUrl.split("/approve/")[1]!;

  async function requestAndApprove(key: string, draftId: string, reviewer = ownerId, now?: Date) {
    const req = await call(key, "request_store_approval", { draft_id: draftId });
    expect(req.ok, req.raw).toBe(true);
    const outcome = await approvals.approveRequest(
      reviewer,
      requestIdOf(req.data.approval_url as string),
      { channel: "web", revision: req.data.revision as number },
      now,
    );
    return { req, outcome };
  }

  async function storesFor(draftId: string) {
    return prisma.vendor.count({ where: { demoExternalRef: `sb-${draftId.toLowerCase()}` } });
  }

  async function approvalIds(draftId: string) {
    return (await prisma.storeDraftApproval.findMany({ where: { draftId }, select: { id: true } })).map((r) => r.id);
  }

  // ─── end to end ────────────────────────────────────────────────────

  it("image → draft → patch → instruction → approval → owner approves on screen → store; confirm again → same store", async () => {
    const created = await call(k1, "create_store_draft", { images: [{ base64: photo, mime_type: "image/jpeg" }] });
    expect(created.ok, created.raw).toBe(true);
    const draftId = created.data.draft_id as string;
    expect(created.data.revision).toBe(1);
    expect(created.data.summary).toContain(STORE_NAME);
    expect(created.data.items_without_price).toBe(1);
    expect(fakeModel.calls).toContain("record_store_details");
    expect(await prisma.storeDraftImage.count({ where: { draftId } })).toBe(1);

    const patched = await call(k1, "update_store_draft", {
      draft_id: draftId,
      patch: { ops: [{ op: "set_item", match: "brownie box", set: { pricePaise: 65000 } }] },
      expected_revision: 1,
    });
    expect(patched.ok, patched.raw).toBe(true);
    expect(patched.data.revision).toBe(2);
    expect(patched.data.summary).toMatch(/Brownie Box.*650/);

    const instructed = await call(k1, "update_store_draft", { draft_id: draftId, instruction: "the truffle cake is 900" });
    expect(instructed.ok, instructed.raw).toBe(true);
    expect(instructed.data.revision).toBe(3);
    expect(instructed.data.items_without_price).toBe(0);

    expect((await call(k1, "get_store_draft", { draft_id: draftId })).data.approval_status).toBe("none");
    await expectErr(call(k1, "confirm_store_draft", { draft_id: draftId, revision: 3 }), "approval_required");

    const req = await call(k1, "request_store_approval", { draft_id: draftId });
    expect(req.ok, req.raw).toBe(true);
    expect(req.data.revision).toBe(3);
    expect(req.data.approval_url).toMatch(/\/approve\/[a-z0-9]+$/);
    expect((await call(k1, "get_store_draft", { draft_id: draftId })).data.approval_status).toBe("pending");

    // Stand-in for the owner pressing Approve on /approve/<id> in their signed-in browser.
    const outcome = await approvals.approveRequest(ownerId, requestIdOf(req.data.approval_url as string), { channel: "web", revision: 3 });
    expect(outcome.kind).toBe("approved");
    expect((await call(k1, "get_store_draft", { draft_id: draftId })).data.approval_status).toBe("approved");

    const confirmed = await call(k1, "confirm_store_draft", { draft_id: draftId, revision: 3 });
    expect(confirmed.ok, confirmed.raw).toBe(true);
    expect(confirmed.data.already_created).toBe(false);
    expect(confirmed.data.store_url).toMatch(/\/s\//);
    expect(await storesFor(draftId)).toBe(1);

    const again = await call(k1, "confirm_store_draft", { draft_id: draftId, revision: 3 });
    expect(again.ok, again.raw).toBe(true);
    expect(again.data.store_id).toBe(confirmed.data.store_id);
    expect(again.data.already_created).toBe(true);
    expect(await storesFor(draftId)).toBe(1);

    const after = await call(k1, "get_store_draft", { draft_id: draftId });
    expect(after.data.status).toBe("committed");
    expect(after.data.approval_status).toBe("used");

    const items = await prisma.menuItem.findMany({ where: { vendorId: confirmed.data.store_id as string }, select: { name: true, priceInPaise: true } });
    expect(items.map((i) => [i.name, i.priceInPaise]).sort()).toEqual([
      ["Brownie Box", 65000],
      ["Chocolate Truffle Cake", 90000],
    ]);
  });

  it("extract_store_details reads without creating a draft", async () => {
    const before = await prisma.storeDraft.count({ where: { ownerUserId: ownerId } });
    const r = await call(k1, "extract_store_details", { images: [{ base64: photo }] });
    expect(r.ok, r.raw).toBe(true);
    expect((r.data.business as { name: { value: string } }).name.value).toBe(STORE_NAME);
    expect(await prisma.storeDraft.count({ where: { ownerUserId: ownerId } })).toBe(before);
  });

  // ─── the approval gap ─────────────────────────────────────────────

  it("(a) confirm_store_draft called directly fails", async () => {
    const d = await newDraft();
    await expectErr(call(k1, "confirm_store_draft", { draft_id: d.id, revision: d.revision }), "approval_required");
    expect(await storesFor(d.id)).toBe(0);
  });

  it("(b) get_store_draft + confirm_store_draft: no read returns an approval id or token, and confirm fails", async () => {
    const d = await newDraft();
    await call(k1, "request_store_approval", { draft_id: d.id });
    const reads = [
      await call(k1, "get_store_draft", { draft_id: d.id }),
      await call(k1, "list_store_drafts"),
      await call(k1, "update_store_draft", { draft_id: d.id, patch: { ops: [{ op: "set_fulfilment", value: "both" }] } }),
      await call(k1, "add_products", { draft_id: d.id, items: [{ name: "Lemon Loaf", pricePaise: 45000 }] }),
    ];
    const ids = await approvalIds(d.id);
    expect(ids.length).toBeGreaterThan(0);
    for (const r of reads) {
      expect(r.ok, r.raw).toBe(true);
      for (const id of ids) expect(r.raw).not.toContain(id);
      expect(r.raw).not.toMatch(/\/approve\//);
      expect(r.raw).not.toMatch(/approval_(url|id|token)|request_id/);
    }
    const g = await call(k1, "get_store_draft", { draft_id: d.id });
    await expectErr(call(k1, "confirm_store_draft", { draft_id: d.id, revision: g.data.revision }), "approval_required");
    expect(await storesFor(d.id)).toBe(0);
  });

  it("(c) request_store_approval + confirm without the owner approving fails", async () => {
    const d = await newDraft();
    const req = await call(k1, "request_store_approval", { draft_id: d.id });
    await expectErr(call(k1, "confirm_store_draft", { draft_id: d.id, revision: req.data.revision }), "approval_required");
    expect(await storesFor(d.id)).toBe(0);
  });

  it("(d) an approval given for one key does not work from another key of the same user", async () => {
    const d = await newDraft();
    const { outcome } = await requestAndApprove(k1, d.id);
    expect(outcome.kind).toBe("approved");
    await expectErr(call(k2, "confirm_store_draft", { draft_id: d.id, revision: d.revision }), "approval_required");
    expect((await call(k2, "get_store_draft", { draft_id: d.id })).data.approval_status).toBe("none");
    expect(await storesFor(d.id)).toBe(0);
  });

  it("(e) another user's key cannot confirm (not_found)", async () => {
    const d = await newDraft();
    await requestAndApprove(k1, d.id);
    await expectErr(call(kb, "confirm_store_draft", { draft_id: d.id, revision: d.revision }), "not_found");
    expect(await storesFor(d.id)).toBe(0);
  });

  it("(f) editing an approved draft makes the approval stale", async () => {
    const d = await newDraft();
    const { outcome } = await requestAndApprove(k1, d.id);
    expect(outcome.kind).toBe("approved");
    const edited = await call(k1, "update_store_draft", { draft_id: d.id, patch: { ops: [{ op: "set_theme", value: "green" }] } });
    expect(edited.data.revision).toBe(d.revision + 1);
    await expectErr(call(k1, "confirm_store_draft", { draft_id: d.id, revision: d.revision }), "revision_mismatch");
    await expectErr(call(k1, "confirm_store_draft", { draft_id: d.id, revision: d.revision + 1 }), "approval_required");
    expect(await storesFor(d.id)).toBe(0);
  });

  it("(g) an expired approval fails", async () => {
    const d = await newDraft();
    const { outcome } = await requestAndApprove(k1, d.id, ownerId, new Date(Date.now() - 31 * 60_000));
    expect(outcome.kind).toBe("approved");
    const r = await expectErr(call(k1, "confirm_store_draft", { draft_id: d.id, revision: d.revision }), "approval_required");
    expect(r.data.message).toMatch(/expired/);
    expect((await call(k1, "get_store_draft", { draft_id: d.id })).data.approval_status).toBe("expired");
    expect(await storesFor(d.id)).toBe(0);
  });

  it("(h) an already-used approval fails", async () => {
    const d = await newDraft();
    await requestAndApprove(k1, d.id);
    // Mark it used (as a commit would) while the draft stays open: it must not authorise again.
    await prisma.storeDraftApproval.updateMany({ where: { draftId: d.id, status: "APPROVED" }, data: { status: "USED", usedAt: new Date() } });
    await expectErr(call(k1, "confirm_store_draft", { draft_id: d.id, revision: d.revision }), "approval_required");
    expect(await storesFor(d.id)).toBe(0);
  });

  it("(i) an approval by a different reviewer is refused (not_found) and confirm still fails", async () => {
    const d = await newDraft();
    const { outcome } = await requestAndApprove(k1, d.id, otherId);
    expect(outcome.kind).toBe("not_found");
    expect(await prisma.storeDraftApproval.count({ where: { draftId: d.id, status: "APPROVED" } })).toBe(0);
    await expectErr(call(k1, "confirm_store_draft", { draft_id: d.id, revision: d.revision }), "approval_required");
    expect(await storesFor(d.id)).toBe(0);
  });

  // ─── tenancy and keys ─────────────────────────────────────────────

  it("another tenant's key cannot read, edit, request approval for, discard or confirm the draft, nor see it listed", async () => {
    const d = await newDraft();
    await expectErr(call(kb, "get_store_draft", { draft_id: d.id }), "not_found");
    await expectErr(call(kb, "update_store_draft", { draft_id: d.id, patch: { ops: [{ op: "set_theme", value: "red" }] } }), "not_found");
    await expectErr(call(kb, "update_store_draft", { draft_id: d.id, instruction: "the truffle cake is 900" }), "not_found");
    await expectErr(call(kb, "add_products", { draft_id: d.id, items: [{ name: "Spy cake" }] }), "not_found");
    await expectErr(call(kb, "request_store_approval", { draft_id: d.id }), "not_found");
    await expectErr(call(kb, "discard_store_draft", { draft_id: d.id }), "not_found");
    await expectErr(call(kb, "confirm_store_draft", { draft_id: d.id, revision: d.revision }), "not_found");

    const bList = await call(kb, "list_store_drafts");
    expect(bList.raw).not.toContain(d.id);
    const own = await newDraft(kb);
    const bList2 = (await call(kb, "list_store_drafts")).data.drafts as { draft_id: string }[];
    expect(bList2.map((x) => x.draft_id)).toEqual([own.id]);
    const aList = (await call(k1, "list_store_drafts")).data.drafts as { draft_id: string }[];
    expect(aList.map((x) => x.draft_id)).toContain(d.id);
    expect(aList.map((x) => x.draft_id)).not.toContain(own.id);

    const still = await call(k1, "get_store_draft", { draft_id: d.id });
    expect(still.data.status).toBe("open");
    expect(still.data.revision).toBe(d.revision);
  });

  it("mark_outreach_sent: only the owner, only once it is a store; invite, repeat ignored, later a follow-up", async () => {
    const d = await newDraft();
    await expectErr(call(k1, "mark_outreach_sent", { draft_id: d.id }), "invalid_input");

    await requestAndApprove(k1, d.id);
    const confirmed = await call(k1, "confirm_store_draft", { draft_id: d.id, revision: d.revision });
    expect(confirmed.ok, confirmed.raw).toBe(true);
    const vendorId = confirmed.data.store_id as string;

    await expectErr(call(kb, "mark_outreach_sent", { draft_id: d.id }), "not_found");
    await expectErr(call(k1, "mark_outreach_sent", { draft_id: "no-such-draft" }), "not_found");
    expect(await prisma.demoPipeline.findUnique({ where: { vendorId } })).toBeNull();

    const first = await call(k1, "mark_outreach_sent", { draft_id: d.id });
    expect(first.ok, first.raw).toBe(true);
    expect(first.data.recorded).toBe("invite_sent");
    const p1 = await prisma.demoPipeline.findUniqueOrThrow({ where: { vendorId } });
    expect(p1.inviteSentAt).not.toBeNull();
    expect(p1.nudgeCount).toBe(0);
    const audit = await prisma.demoAuditLog.findFirst({
      where: { externalRef: `sb-${d.id.toLowerCase()}`, action: "invite_sent" },
      select: { actor: true },
    });
    expect(audit?.actor).toMatch(/^mcp:/);

    const repeat = await call(k1, "mark_outreach_sent", { draft_id: d.id });
    expect(repeat.ok, repeat.raw).toBe(true);
    expect(repeat.data.recorded).toBe("already_recorded");
    expect((await prisma.demoPipeline.findUniqueOrThrow({ where: { vendorId } })).nudgeCount).toBe(0);

    // A message reported after the repeat window is a follow-up.
    await prisma.demoPipeline.update({ where: { vendorId }, data: { inviteSentAt: new Date(Date.now() - 3 * 86_400_000) } });
    const later = await call(k1, "mark_outreach_sent", { draft_id: d.id });
    expect(later.ok, later.raw).toBe(true);
    expect(later.data.recorded).toBe("follow_up_sent");
    expect((await prisma.demoPipeline.findUniqueOrThrow({ where: { vendorId } })).nudgeCount).toBe(1);
  });

  it("upload_store_logo / upload_store_banner: an open draft takes the image and moves on a revision", async () => {
    const d = await newDraft();
    const r = await call(k1, "upload_store_logo", { draft_id: d.id, image: { base64: photo } });
    expect(r.ok, r.raw).toBe(true);
    expect(r.data.applied_to).toBe("draft");
    expect(r.data.revision).toBe(d.revision + 1);
    const row = await prisma.storeDraft.findUniqueOrThrow({ where: { id: d.id }, select: { draft: true, images: { select: { id: true } } } });
    const data = row.draft as { logoImageId: string | null; bannerImageId: string | null };
    expect(row.images.map((i) => i.id)).toContain(data.logoImageId);
    expect(data.bannerImageId).toBeNull();

    // Same checks as every Store Builder image, before anything is stored.
    const before = row.images.length;
    await expectErr(call(k1, "upload_store_banner", { draft_id: d.id, image: { base64: Buffer.from("not an image").toString("base64") } }), "image_rejected");
    await expectErr(call(k1, "upload_store_banner", { draft_id: d.id, image: { url: "https://www.instagram.com/p/abc/" } }), "image_rejected");
    expect(await prisma.storeDraftImage.count({ where: { draftId: d.id } })).toBe(before);

    await expectErr(call(kb, "upload_store_logo", { draft_id: d.id, image: { base64: photo } }), "not_found");
    await expectErr(call(k1, "upload_store_logo", { draft_id: d.id, image: { base64: photo }, expected_revision: d.revision }), "revision_mismatch");
  });

  it("upload_store_banner on a draft that is a store changes the demo store, never a claimed one", async () => {
    const d = await newDraft();
    await requestAndApprove(k1, d.id);
    const confirmed = await call(k1, "confirm_store_draft", { draft_id: d.id, revision: d.revision });
    expect(confirmed.ok, confirmed.raw).toBe(true);
    const vendorId = confirmed.data.store_id as string;

    const { env } = await import("@/lib/env");
    const saved = env.BLOB_READ_WRITE_TOKEN;
    env.BLOB_READ_WRITE_TOKEN = "test-token";
    try {
      const r = await call(k1, "upload_store_banner", { draft_id: d.id, image: { base64: photo } });
      expect(r.ok, r.raw).toBe(true);
      expect(r.data.applied_to).toBe("store");
      const v = await prisma.vendor.findUniqueOrThrow({ where: { id: vendorId }, select: { bannerUrl: true } });
      expect(v.bannerUrl).toBe(r.data.image_url);
      expect(v.bannerUrl).toContain(`store/${vendorId}/banner.`);
      const audit = await prisma.demoAuditLog.findFirst({ where: { vendorId, action: "image" }, select: { actor: true } });
      expect(audit?.actor).toMatch(/^mcp:/);

      await expectErr(call(kb, "upload_store_banner", { draft_id: d.id, image: { base64: photo } }), "not_found");

      await prisma.vendor.update({ where: { id: vendorId }, data: { isDemo: false } });
      await expectErr(call(k1, "upload_store_logo", { draft_id: d.id, image: { base64: photo } }), "draft_closed");
      expect((await prisma.vendor.findUniqueOrThrow({ where: { id: vendorId }, select: { logoUrl: true } })).logoUrl).toBeNull();
    } finally {
      env.BLOB_READ_WRITE_TOKEN = saved;
      await prisma.vendor.update({ where: { id: vendorId }, data: { isDemo: true } });
    }
  });

  it("list_pipeline lists the caller's Store Builder stores (the SALES Today gap), no one else's, no contacts", async () => {
    const d = await newDraft();
    await requestAndApprove(k1, d.id);
    const confirmed = await call(k1, "confirm_store_draft", { draft_id: d.id, revision: d.revision });
    expect(confirmed.ok, confirmed.raw).toBe(true);
    const ref = `sb-${d.id.toLowerCase()}`;

    const mine = await call(k1, "list_pipeline", {});
    expect(mine.ok, mine.raw).toBe(true);
    expect(mine.data.scope).toBe("mine");
    const stores = mine.data.stores as { ref: string; draft_id: string | null; status: string }[];
    const entry = stores.find((x) => x.ref === ref);
    expect(entry?.draft_id).toBe(d.id);
    expect(entry?.status).toBe("built");
    expect((mine.data.today as { ref: string }[]).map((x) => x.ref)).toContain(ref);
    expect(mine.raw).not.toMatch(/"(phone|contact_email|contact_name)"/);

    // A SALES caller asking for everything still gets their own stores.
    const all = await call(kb, "list_pipeline", { scope: "all" });
    expect(all.data.scope).toBe("mine");
    expect(all.raw).not.toContain(ref);

    // The admin pages' SALES scope sees it too (lib/sales-scope.ts).
    const scope = await import("@/lib/sales-scope");
    expect(await scope.demoVendorIdsBuiltBy(`admin:${ownerId}`)).toContain(confirmed.data.store_id);
    expect(await scope.demoVendorIdsBuiltBy(`admin:${otherId}`)).not.toContain(confirmed.data.store_id);
  });

  it("the owner can discard; a discarded draft cannot be confirmed", async () => {
    const d = await newDraft();
    await requestAndApprove(k1, d.id);
    const r = await call(k1, "discard_store_draft", { draft_id: d.id });
    expect(r.ok, r.raw).toBe(true);
    await expectErr(call(k1, "confirm_store_draft", { draft_id: d.id, revision: d.revision }), "draft_closed");
    expect(await storesFor(d.id)).toBe(0);
  });

  it("a revoked key, a wrong key and no key are refused at the route with 401", async () => {
    for (const key of [kRevoked, `awzk_${"a".repeat(43)}`, null]) {
      const res = await http.handleMcpHttpRequest(post(key, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }));
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
    }
  });

  it("no tool result in this file carried an approval id (except request_store_approval's own link)", async () => {
    const ids = (await prisma.storeDraftApproval.findMany({ where: { ownerUserId: { in: userIds } }, select: { id: true } })).map((r) => r.id);
    expect(ids.length).toBeGreaterThan(0);
    for (const s of seen) {
      if (s.tool === "request_store_approval") continue;
      for (const id of ids) expect(s.raw, s.tool).not.toContain(id);
    }
  });
});
