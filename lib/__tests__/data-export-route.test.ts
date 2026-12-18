import { strFromU8, unzipSync } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `GET /api/me/export` and `buildDataExport` with the database mocked: the ZIP's
 * layout, that every store query is scoped to that store, that only the selected
 * columns come out (a secret in the row never reaches a file), paging, and the
 * route's 401 / 429 / 413 / 200 answers.
 */

type Row = Record<string, unknown>;
type FindArgs = { where: Row; select: Record<string, true>; take?: number; cursor?: { id: string } };

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  limitCheck: vi.fn(),
  calls: [] as { model: string; args: unknown }[],
  rows: {} as Record<string, Record<string, unknown>[]>,
  maxBytes: 4_400_000,
}));

vi.mock("@/lib/data-export", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/data-export")>();
  return {
    ...real,
    get MAX_EXPORT_BYTES() {
      return mocks.maxBytes;
    },
  };
});

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/auth", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/lib/ratelimit", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/ratelimit")>();
  return { ...real, dataExportRateLimit: { check: mocks.limitCheck } };
});
vi.mock("@/lib/prisma", () => {
  /** Keeps only the selected keys, like Prisma does. */
  const pick = (row: Row, select: Record<string, unknown>) =>
    Object.fromEntries(Object.keys(select).filter((k) => !(select[k] instanceof Object)).map((k) => [k, row[k]]));
  const delegate = (model: string) => ({
    findMany: vi.fn(async (args: FindArgs) => {
      mocks.calls.push({ model, args });
      const all = mocks.rows[model] ?? [];
      const start = args.cursor ? all.findIndex((r) => r.id === args.cursor!.id) + 1 : 0;
      return all.slice(start, args.take === undefined ? undefined : start + args.take).map((r) => pick(r, args.select));
    }),
    findUnique: vi.fn(async (args: { where: Row; select: Record<string, true> }) => {
      mocks.calls.push({ model, args });
      const row = (mocks.rows[model] ?? [])[0];
      return row ? pick(row, args.select) : null;
    }),
  });
  const names = [
    "user", "vendor", "vendorSettings", "menuItem", "itemVariant", "menuItemImage", "stockPurchase",
    "offer", "drop", "dropItem", "transaction", "orderItem", "receipt", "orderFeedback", "dailySummary",
    "expense", "subscriptionEvent", "referralCredit", "supportAccessGrant", "supportAccessLog",
    "voiceParseLog", "ownerSurveyResponse", "pushSubscription", "dataNominee",
  ];
  const client: Record<string, unknown> = Object.fromEntries(names.map((n) => [n, delegate(n)]));
  client.staffMember = {
    findMany: vi.fn(async (args: FindArgs & { where: { role?: string } }) => {
      mocks.calls.push({ model: "staffMember", args });
      if (args.where.role === "OWNER") return [{ vendor: { id: "v1", name: "Sam Store", slug: "sam-store" } }];
      if (args.where.userId) {
        return [{ role: "OWNER", isActive: true, createdAt: new Date("2026-11-01T00:00:00Z"), vendor: { name: "Sam Store", slug: "sam-store" } }];
      }
      return (mocks.rows.staffMember ?? []).map((r) => pick(r, args.select));
    }),
  };
  return { prisma: client };
});

import { GET } from "@/app/api/me/export/route";
import { STORE_TABLES } from "@/lib/data-export";
import { buildDataExport } from "@/lib/data-export-server";

function unzip(bytes: Uint8Array): Record<string, string> {
  return Object.fromEntries(Object.entries(unzipSync(bytes)).map(([k, v]) => [k, strFromU8(v)]));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.calls.length = 0;
  mocks.requireUser.mockResolvedValue({ user: { id: "u1" } });
  mocks.limitCheck.mockResolvedValue({ ok: true, limit: 5, remaining: 4, resetAt: Date.now() + 1000 });
  mocks.rows = {
    user: [{ id: "u1", name: "Sam", email: "sam@example.in", passwordHash: "$2b$10$SECRETHASH", role: "USER", createdAt: new Date() }],
    vendor: [{ id: "v1", slug: "sam-store", name: "Sam Store", demoExternalRef: "INTERNAL-REF" }],
    vendorSettings: [{ id: "s1", vendorId: "v1", theme: "green", razorpayKeySecretEnc: "ENC-SECRET", razorpayWebhookSecretEnc: "ENC-WH" }],
    menuItem: [{ id: "m1", vendorId: "v1", name: "Masala Chai", priceInPaise: 2000 }],
    transaction: [
      {
        id: "t1", vendorId: "v1", billNumber: "AWZ-20261213-0001", totalPaise: 4000, customerName: "Asha",
        customerPhone: "+919876543210", deliveryAddress: "12, MG Road", orderToken: "SECRET-ORDER-TOKEN",
        riderToken: "SECRET-RIDER", createdAt: new Date("2026-12-13T06:00:00Z"),
      },
    ],
    staffMember: [{ id: "st1", vendorId: "v1", userId: "u1", name: "Sam", role: "OWNER", isActive: true }],
    pushSubscription: [{ id: "p1", vendorId: "v1", label: "Phone", endpoint: "https://push.example/SECRET", p256dh: "KEY", auth: "AUTH" }],
    dataNominee: [{ id: "n1", userId: "u1", position: 0, name: "Ravi", email: "ravi@example.in", phone: null }],
  };
});

describe("buildDataExport", () => {
  it("writes README first, account.json, and the store folder with every table", async () => {
    const { zip, storeCount } = await buildDataExport("u1", new Date("2026-12-13T20:00:00Z"));
    expect(storeCount).toBe(1);
    const names = Object.keys(unzipSync(zip));
    expect(names[0]).toBe("README.txt");
    expect(names).toContain("account.json");
    expect(names).toContain("stores/sam-store/store.json");
    for (const t of STORE_TABLES) expect(names).toContain(`stores/sam-store/${t.file}`);
  });

  it("scopes every store query to that store", async () => {
    await buildDataExport("u1");
    const nomineeCall = mocks.calls.find((c) => c.model === "dataNominee");
    expect(JSON.stringify(nomineeCall?.args)).toContain('"userId":"u1"');
    const storeCalls = mocks.calls.filter(
      // The login and its nominees are the person's, not a store's.
      (c) =>
        c.model !== "user" &&
        c.model !== "dataNominee" &&
        !(c.model === "staffMember" && !JSON.stringify(c.args).includes("vendorId")),
    );
    expect(storeCalls.length).toBe(STORE_TABLES.length + 2);
    for (const c of storeCalls) expect(JSON.stringify(c.args), c.model).toContain('"v1"');
  });

  it("carries the buyer's full details but never a secret column", async () => {
    const files = unzip((await buildDataExport("u1")).zip);
    const orders = files["stores/sam-store/orders.csv"]!;
    expect(orders).toContain("+919876543210");
    expect(orders).toContain("Asha");
    expect(orders).toContain('"12, MG Road"');
    expect(orders).toContain("40.00");
    expect(files["stores/sam-store/items.csv"]).toContain("Masala Chai");
    const everything = Object.values(files).join("\n");
    for (const secret of ["SECRETHASH", "ENC-SECRET", "ENC-WH", "SECRET-ORDER-TOKEN", "SECRET-RIDER", "push.example", "INTERNAL-REF"]) {
      expect(everything, secret).not.toContain(secret);
    }
    const account = JSON.parse(files["account.json"]!);
    expect(account.account.email).toBe("sam@example.in");
    expect(account.stores[0]).toMatchObject({ store: "Sam Store", role: "OWNER" });
    expect(account.nominees).toEqual([{ name: "Ravi", email: "ravi@example.in", phone: null }]);
    expect(JSON.parse(files["stores/sam-store/store.json"]!).settings.theme).toBe("green");
  });

  it("pages through a big table", async () => {
    mocks.rows.menuItem = Array.from({ length: 1500 }, (_, i) => ({ id: `m${String(i).padStart(5, "0")}`, name: `Item ${i}` }));
    const files = unzip((await buildDataExport("u1")).zip);
    const lines = files["stores/sam-store/items.csv"]!.trim().split("\r\n");
    expect(lines.length).toBe(1501);
    expect(mocks.calls.filter((c) => c.model === "menuItem").length).toBe(2);
  });
});

describe("GET /api/me/export", () => {
  it("answers a ZIP download", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/zip");
    expect(res.headers.get("Content-Disposition")).toMatch(/^attachment; filename="awaazdo-data-\d{4}-\d{2}-\d{2}\.zip"$/);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    const files = unzip(new Uint8Array(await res.arrayBuffer()));
    expect(files["README.txt"]).toContain("sam@example.in");
  });

  it("401 without a session", async () => {
    mocks.requireUser.mockRejectedValue(new Error("Unauthorized"));
    expect((await GET()).status).toBe(401);
  });

  it("429 past the hourly limit, before reading anything", async () => {
    mocks.limitCheck.mockResolvedValue({ ok: false, limit: 5, remaining: 0, resetAt: Date.now() + 60_000 });
    const res = await GET();
    expect(res.status).toBe(429);
    expect(mocks.calls).toEqual([]);
  });

  it("413 when the ZIP would pass the response cap", async () => {
    mocks.maxBytes = 200;
    try {
      const res = await GET();
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual({ error: "export_too_large" });
    } finally {
      mocks.maxBytes = 4_400_000;
    }
  });

  it("keeps the cap under Vercel's 4.5 MB response limit", async () => {
    const real = await vi.importActual<typeof import("@/lib/data-export")>("@/lib/data-export");
    expect(real.MAX_EXPORT_BYTES).toBeLessThan(4_500_000);
  });
});
