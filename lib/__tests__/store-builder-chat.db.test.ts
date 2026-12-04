/**
 * Admin store-builder chat (/api/admin/store-builder/**) — DB integration test. Runs only with
 * DROPS_DB_TEST=1 against a THROWAWAY Postgres (never production); recipe in
 * lib/__tests__/drops.db.test.ts, or `npm run test:drops:db`.
 *
 * Calls the route handlers directly. Stubbed: the session (requirePlatformRole), the model
 * (a fake ModelClient), the private draft image store and the public Blob store. Everything
 * else is real: drafts, revisions, quotas, approval and the demo store.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ENABLED = process.env.DROPS_DB_TEST === "1";

const h = vi.hoisted(() => {
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  return {
    /** null = signed out. */
    user: null as null | { id: string; role: "USER" | "SALES" | "ADMIN" | "SUPER_ADMIN" },
    blobs: new Map<string, { bytes: Uint8Array; mime: string }>(),
    n: 0,
    modelCalls: [] as string[],
  };
});

vi.mock("@/lib/rbac", () => {
  class AuthError extends Error {
    constructor(
      public status: number,
      message: string,
    ) {
      super(message);
    }
  }
  const RANK = { USER: 0, SALES: 1, ADMIN: 2, SUPER_ADMIN: 3 } as const;
  return {
    AuthError,
    requirePlatformRole: vi.fn(async (required: keyof typeof RANK) => {
      if (!h.user) throw new AuthError(401, "Unauthorized");
      if (RANK[h.user.role] < RANK[required]) throw new AuthError(403, "Forbidden");
      return { user: { id: h.user.id, role: h.user.role, name: "Test", email: "t@example.test" } };
    }),
  };
});

vi.mock("@/lib/store-builder/image-store-server", () => ({
  putDraftImage: vi.fn(async (draftId: string, img: { bytes: Uint8Array; mime: string }) => {
    const blobUrl = `mem://draft/${draftId}/${++h.n}`;
    h.blobs.set(blobUrl, { bytes: img.bytes, mime: img.mime });
    return { blobUrl };
  }),
  readDraftImage: vi.fn(async (url: string) => h.blobs.get(url) ?? null),
  deleteDraftImageBlobs: vi.fn(async (urls: string[]) => {
    for (const u of urls) h.blobs.delete(u);
  }),
  draftImageToken: vi.fn(() => "test-token"),
}));

vi.mock("@vercel/blob", () => ({
  put: vi.fn(async (p: string) => ({ url: `https://public.blob.test/${p}` })),
  del: vi.fn(async () => undefined),
}));

vi.mock("@/lib/store-builder/model-client", () => {
  const f = (value: unknown, confidence = 0.9, source = "image") => ({ value, source, confidence });
  const nul = () => ({ value: null, source: "inferred", confidence: 0 });
  const item = (name: string, price: number | null) => ({
    name: f(name),
    description: nul(),
    price: price === null ? nul() : f(price),
    unit: nul(),
    category: f("Bakes"),
    variants: [],
    sourceImageIndex: 0,
  });
  const extraction = {
    business: {
      name: f("Crumb Test Bakery", 0.95),
      category: f("home_bakery", 0.9, "inferred"),
      tagline: nul(),
      area: f("Baner, Pune", 0.8),
      phone: { ...nul(), owner: "unsure" },
      instagram: { ...nul(), owner: "unsure" },
      whatsapp: { ...nul(), owner: "unsure" },
      languageHint: nul(),
    },
    items: [item("Brownie Box", 600), item("Chocolate Truffle Cake", null)],
    cutoffHints: [],
    brandColours: [],
    crops: [],
    images: [{ index: 0, usable: true, kind: "menu", reason: null }],
    otherPeoplesDataSeen: false,
    notes: [],
  };
  return {
    anthropicModelClient: () => ({
      async callTool(args: { tool: { name: string }; content: { type: string; text?: string }[] }) {
        h.modelCalls.push(args.tool.name);
        if (args.tool.name === "propose_draft_changes") {
          const said = args.content.map((c) => c.text ?? "").join("\n");
          if (said.includes("make the brownie box 650")) {
            return { ops: [{ op: "set_item", match: "i1", item: { priceRupees: 650 } }], cannotApply: null };
          }
          return { ops: [], cannotApply: "Not a change to this draft." };
        }
        return extraction;
      },
    }),
    storeBuilderModel: () => "fake-model",
  };
});

const TAG = randomBytes(4).toString("hex");
const BASE = "http://localhost:3000";
const IMAGE_B64 = readFileSync(path.join(process.cwd(), "tests/store-builder/images/02-menu-photo.jpg")).toString("base64");

type Json = Record<string, unknown> & { data?: Record<string, unknown> & { open_questions?: { path: string; question: string }[] } };

describe.skipIf(!ENABLED)("admin store-builder chat routes — DB integration", () => {
  let prisma: PrismaClient;
  let drafts: typeof import("@/app/api/admin/store-builder/drafts/route");
  let item: typeof import("@/app/api/admin/store-builder/drafts/[id]/route");
  let messages: typeof import("@/app/api/admin/store-builder/drafts/[id]/messages/route");
  let approval: typeof import("@/app/api/admin/store-builder/drafts/[id]/approval/route");
  let confirm: typeof import("@/app/api/admin/store-builder/drafts/[id]/confirm/route");
  let approveRequest: typeof import("@/lib/store-builder/approvals-server").approveRequest;

  const users = {
    salesA: { id: "", role: "SALES" as const, email: `sb-chat-a-${TAG}@example.test` },
    salesB: { id: "", role: "SALES" as const, email: `sb-chat-b-${TAG}@example.test` },
    plain: { id: "", role: "USER" as const, email: `sb-chat-u-${TAG}@example.test` },
  };
  const draftIds: string[] = [];

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("store-builder-chat.db.test refuses to run against a non-local DATABASE_URL");
    }
    process.env.AUTH_SECRET ??= "db-test-auth-secret-at-least-32-characters";
    process.env.AUTH_URL ??= BASE;
    process.env.DEMO_OWNER_EMAIL ??= `demo-owner-${TAG}@example.test`;
    ({ prisma } = await import("@/lib/prisma"));
    drafts = await import("@/app/api/admin/store-builder/drafts/route");
    item = await import("@/app/api/admin/store-builder/drafts/[id]/route");
    messages = await import("@/app/api/admin/store-builder/drafts/[id]/messages/route");
    approval = await import("@/app/api/admin/store-builder/drafts/[id]/approval/route");
    confirm = await import("@/app/api/admin/store-builder/drafts/[id]/confirm/route");
    ({ approveRequest } = await import("@/lib/store-builder/approvals-server"));
    for (const u of Object.values(users)) {
      const row = await prisma.user.create({ data: { email: u.email, name: "SB chat test", role: u.role } });
      u.id = row.id;
    }
  });

  afterAll(async () => {
    if (!prisma) return;
    const refs = draftIds.map((id) => `sb-${id.toLowerCase()}`);
    const vendors = await prisma.vendor.findMany({ where: { demoExternalRef: { in: refs } }, select: { id: true } });
    const ids = vendors.map((v) => v.id);
    await prisma.receipt.deleteMany({ where: { vendorId: { in: ids } } });
    await prisma.transaction.deleteMany({ where: { vendorId: { in: ids } } });
    await prisma.vendor.deleteMany({ where: { id: { in: ids } } });
    await prisma.demoAuditLog.deleteMany({ where: { externalRef: { in: refs } } });
    await prisma.user.deleteMany({ where: { email: { in: Object.values(users).map((u) => u.email) } } });
    await prisma.$disconnect();
  });

  beforeEach(() => {
    h.user = { id: users.salesA.id, role: "SALES" };
  });

  const as = (u: { id: string; role: "USER" | "SALES" }) => {
    h.user = { id: u.id, role: u.role };
  };

  function req(method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Request {
    return new Request(`${BASE}${p}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  const none = { params: Promise.resolve({} as Record<string, never>) };
  const of = (id: string) => ({ params: Promise.resolve({ id }) });

  async function json(res: Response): Promise<Json> {
    return (await res.json()) as Json;
  }

  async function createFromImage(): Promise<Json> {
    const res = await drafts.POST(
      req("POST", "/api/admin/store-builder/drafts", { images: [{ base64: IMAGE_B64, mime_type: "image/jpeg" }] }),
      none,
    );
    expect(res.status).toBe(201);
    const body = await json(res);
    draftIds.push(String(body.data!.draft_id));
    return body;
  }

  it("image → summary with open questions; one edit → revision 2; confirm needs approval; approve → demo store", async () => {
    const created = await createFromImage();
    const d = created.data!;
    const id = String(d.draft_id);
    expect(d.revision).toBe(1);
    expect(d.status).toBe("open");
    expect(String(d.summary)).toContain("Crumb Test Bakery");
    expect(d.open_questions!.length).toBeGreaterThan(0);
    expect(d.open_questions!.some((q) => /truffle/i.test(q.question) || q.path.includes("pricePaise"))).toBe(true);
    expect(d.preview_url).toEqual(expect.stringContaining("/"));

    const edit = await messages.POST(
      req("POST", `/api/admin/store-builder/drafts/${id}/messages`, { text: "make the brownie box 650", expected_revision: 1 }),
      of(id),
    );
    expect(edit.status).toBe(200);
    const edited = (await json(edit)).data!;
    expect(edited.revision).toBe(2);
    expect(String(edited.summary)).toMatch(/Brownie Box[^\n]*650/);
    const row = await prisma.storeDraft.findUniqueOrThrow({ where: { id }, select: { draft: true, channel: true } });
    const items = (row.draft as { items: { name: { value: string }; pricePaise: { value: number | null } }[] }).items;
    expect(items.find((i) => i.name.value === "Brownie Box")?.pricePaise.value).toBe(65000);

    const early = await confirm.POST(req("POST", `/api/admin/store-builder/drafts/${id}/confirm`, { revision: 2 }), of(id));
    expect(early.status).toBe(403);
    expect((await json(early)).error).toBe("approval_required");

    const ask = await approval.POST(req("POST", `/api/admin/store-builder/drafts/${id}/approval`), of(id));
    expect(ask.status).toBe(201);
    const asked = (await json(ask)).data!;
    expect(asked.revision).toBe(2);
    const requestId = String(asked.approval_url).split("/approve/")[1]!;
    expect(requestId).toMatch(/^[a-z0-9]{10,40}$/);

    // Stands in for the owner pressing Approve on /approve/<id> in their own session.
    const outcome = await approveRequest(users.salesA.id, requestId, { channel: "web", revision: 2 });
    expect(outcome.kind).toBe("approved");

    const ok = await confirm.POST(req("POST", `/api/admin/store-builder/drafts/${id}/confirm`, { revision: 2 }), of(id));
    expect(ok.status).toBe(200);
    const store = (await json(ok)).data!;
    expect(String(store.store_url)).toContain("/s/");
    const vendor = await prisma.vendor.findUniqueOrThrow({ where: { id: String(store.store_id) }, select: { isDemo: true } });
    expect(vendor.isDemo).toBe(true);

    const after = await item.GET(req("GET", `/api/admin/store-builder/drafts/${id}`), of(id));
    expect((await json(after)).data!.status).toBe("committed");

    const list = await drafts.GET(req("GET", "/api/admin/store-builder/drafts"), none);
    const listed = (await list.json()) as { data: { draft_id: string; status: string }[] };
    expect(listed.data.find((x) => x.draft_id === id)?.status).toBe("committed");
  });

  it("photos as a follow-up go to add_products; text sent with them is flagged as not applied", async () => {
    const id = String((await createFromImage()).data!.draft_id);
    const res = await messages.POST(
      req("POST", `/api/admin/store-builder/drafts/${id}/messages`, {
        text: "more of their stuff",
        images: [{ base64: IMAGE_B64, mime_type: "image/jpeg" }],
      }),
      of(id),
    );
    expect(res.status).toBe(200);
    const d = (await json(res)).data!;
    expect(d.revision).toBe(2);
    expect(d.text_ignored).toBe(true);
    expect(await prisma.storeDraftImage.count({ where: { draftId: id } })).toBe(2);
  });

  it("a second SALES user can't see, edit, approve, confirm or discard the first one's draft (404)", async () => {
    const id = String((await createFromImage()).data!.draft_id);
    as(users.salesB);
    const list = (await (await drafts.GET(req("GET", "/api/admin/store-builder/drafts"), none)).json()) as { data: { draft_id: string }[] };
    expect(list.data.some((x) => x.draft_id === id)).toBe(false);
    const calls: Response[] = [
      await item.GET(req("GET", `/api/admin/store-builder/drafts/${id}`), of(id)),
      await messages.POST(req("POST", `/api/admin/store-builder/drafts/${id}/messages`, { text: "make the brownie box 650" }), of(id)),
      await messages.POST(
        req("POST", `/api/admin/store-builder/drafts/${id}/messages`, {
          patch: { ops: [{ op: "set_profile", field: "name", value: "Stolen" }] },
        }),
        of(id),
      ),
      await approval.POST(req("POST", `/api/admin/store-builder/drafts/${id}/approval`), of(id)),
      await confirm.POST(req("POST", `/api/admin/store-builder/drafts/${id}/confirm`, { revision: 1 }), of(id)),
      await item.DELETE(req("DELETE", `/api/admin/store-builder/drafts/${id}`), of(id)),
    ];
    for (const res of calls) {
      expect(res.status).toBe(404);
      expect((await res.json()).error).toBe("not_found");
    }
    const row = await prisma.storeDraft.findUniqueOrThrow({ where: { id }, select: { revision: true, status: true } });
    expect(row).toEqual({ revision: 1, status: "OPEN" });

    as(users.salesA);
    const del = await item.DELETE(req("DELETE", `/api/admin/store-builder/drafts/${id}`), of(id));
    expect(del.status).toBe(200);
    expect(await del.json()).toEqual({ success: true });
  });

  it("a plain USER gets 404 on every route, before anything is read", async () => {
    const id = String((await createFromImage()).data!.draft_id);
    as(users.plain);
    const calls: Response[] = [
      await drafts.GET(req("GET", "/api/admin/store-builder/drafts"), none),
      await drafts.POST(req("POST", "/api/admin/store-builder/drafts", { text: "Crumb bakery, brownies 600" }), none),
      await item.GET(req("GET", `/api/admin/store-builder/drafts/${id}`), of(id)),
      await item.DELETE(req("DELETE", `/api/admin/store-builder/drafts/${id}`), of(id)),
      await messages.POST(req("POST", `/api/admin/store-builder/drafts/${id}/messages`, { text: "x" }), of(id)),
      await approval.POST(req("POST", `/api/admin/store-builder/drafts/${id}/approval`), of(id)),
      await confirm.POST(req("POST", `/api/admin/store-builder/drafts/${id}/confirm`, { revision: 1 }), of(id)),
    ];
    for (const res of calls) {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "Not found" });
    }
    h.user = null;
    expect((await drafts.GET(req("GET", "/api/admin/store-builder/drafts"), none)).status).toBe(404);
  });

  it("validates input: empty message 400, patch with text 400, oversize body 413", async () => {
    const empty = await drafts.POST(req("POST", "/api/admin/store-builder/drafts", {}), none);
    expect(empty.status).toBe(400);
    const id = String((await createFromImage()).data!.draft_id);
    const mixed = await messages.POST(
      req("POST", `/api/admin/store-builder/drafts/${id}/messages`, {
        text: "x",
        patch: { ops: [{ op: "set_profile", field: "name", value: "Y" }] },
      }),
      of(id),
    );
    expect(mixed.status).toBe(400);
    const big = await drafts.POST(
      req("POST", "/api/admin/store-builder/drafts", { text: "x" }, { "content-length": String(5_000_000) }),
      none,
    );
    expect(big.status).toBe(413);
    expect((await big.json()).error).toBe("payload_too_large");
  });

  it("an unclear instruction comes back as the service's 400 with its message, and the draft is unchanged", async () => {
    const id = String((await createFromImage()).data!.draft_id);
    const res = await messages.POST(req("POST", `/api/admin/store-builder/drafts/${id}/messages`, { text: "hello there" }), of(id));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("invalid_input");
    expect(typeof body.message).toBe("string");
    expect((await prisma.storeDraft.findUniqueOrThrow({ where: { id }, select: { revision: true } })).revision).toBe(1);
  });
});
