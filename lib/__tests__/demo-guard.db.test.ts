/**
 * Demo stores can't take an order or a payment — DB integration test. Runs only with
 * DROPS_DB_TEST=1 against a THROWAWAY Postgres (never production); see
 * lib/__tests__/drops.db.test.ts for the recipe, or `npm run test:drops:db`.
 *
 * Calls the real route handlers. Public routes take a plain Request; seller routes
 * get requireVendorRole mocked to "signed in as <vendor>" (OWNER). Every refusal is
 * checked for the 403 `demo_store` body AND for no rows written.
 */
import { randomBytes } from "node:crypto";

import type { Vendor } from "@prisma/client";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const ENABLED = process.env.DROPS_DB_TEST === "1";

vi.hoisted(() => {
  // Rate limiters must stay local (fail-open): never reach a real Upstash.
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  // So the screenshot route gets past its "not set up" 503 to the demo check.
  process.env.PAYMENT_PROOF_BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_test_token_never_used";
});

const auth = vi.hoisted(() => ({ vendor: null as unknown }));

vi.mock("@/lib/customer-auth", () => ({ getCurrentCustomer: async () => null }));

vi.mock("@/lib/rbac", () => {
  // Not importOriginal: the real module pulls in next-auth, which Vitest can't load.
  class AuthError extends Error {
    constructor(
      public status: number,
      message: string,
    ) {
      super(message);
    }
  }
  class PlanGateError extends AuthError {
    constructor(
      public readonly required: string,
      public readonly current: string,
    ) {
      super(402, "Plan upgrade required");
    }
  }
  class BillingLockedError extends AuthError {
    constructor(public readonly since: Date) {
      super(402, "billing_locked");
    }
  }
  return {
    AuthError,
    PlanGateError,
    BillingLockedError,
    requirePlan: () => {}, // every vendor here is PRO
    requireActiveBilling: () => {},
    requireVendorRole: vi.fn(async () => {
      if (!auth.vendor) throw new AuthError(401, "Unauthorized");
      return { user: {}, staff: { role: "OWNER" }, vendor: auth.vendor, access: { kind: "paid" }, setVendorCookie: null };
    }),
  };
});

const MIN = 60_000;
const BUYER = {
  customerName: "Test Buyer",
  customerPhone: "+919876543210",
  fulfilmentType: "PICKUP",
  paymentMethod: "UPI",
};
const DEMO_BODY = {
  error: "demo_store",
  message:
    "This is a demo store. It can't take orders or payments until the owner claims it and connects their own payments.",
};

describe.skipIf(!ENABLED)("demo store guard — DB integration", () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  const vendorIds: string[] = [];

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("demo-guard.db.test refuses to run against a non-local DATABASE_URL");
    }
    ({ prisma } = await import("@/lib/prisma"));
  });

  afterAll(async () => {
    if (!prisma) return;
    if (vendorIds.length) {
      await prisma.receipt.deleteMany({ where: { vendorId: { in: vendorIds } } });
      await prisma.transaction.deleteMany({ where: { vendorId: { in: vendorIds } } });
      await prisma.vendor.deleteMany({ where: { id: { in: vendorIds } } });
    }
    await prisma.$disconnect();
  });

  async function seed(opts: { isDemo: boolean; demoExpiresAt?: Date | null; acceptMenuOrders?: boolean }) {
    const tag = randomBytes(5).toString("hex");
    const vendor = await prisma.vendor.create({
      data: {
        slug: `demo-guard-${tag}`,
        name: `Demo Guard ${tag}`,
        ownerName: "Owner",
        plan: "PRO",
        upiId: "demo@upi",
        isDemo: opts.isDemo,
        demoExpiresAt: opts.demoExpiresAt ?? null,
        settings: {
          create: {
            publishStorefront: true,
            acceptMenuOrders: opts.acceptMenuOrders ?? true,
            acceptPayOnDelivery: true,
          },
        },
        menuItems: { create: [{ name: "Samosa", priceInPaise: 2000 }] },
      },
      include: { menuItems: true },
    });
    vendorIds.push(vendor.id);
    return vendor;
  }

  async function seedDrop(vendor: { id: string; menuItems: { id: string }[] }) {
    const now = Date.now();
    return prisma.drop.create({
      data: {
        vendorId: vendor.id,
        title: "Saturday Bakes",
        date: new Date(new Date(now).toISOString().slice(0, 10) + "T00:00:00.000Z"),
        fulfilmentMode: "PICKUP",
        fulfilmentStartsAt: new Date(now + 2 * 24 * 60 * MIN),
        fulfilmentEndsAt: new Date(now + 2 * 24 * 60 * MIN + 180 * MIN),
        closesAt: new Date(now + 24 * 60 * MIN),
        status: "OPEN",
        items: { create: [{ menuItemId: vendor.menuItems[0]!.id, priceInPaise: 2000, sortOrder: 0 }] },
      },
      include: { items: true },
    });
  }

  /** A seeded sample order, written straight through Prisma as lib/demo-store.ts does. */
  async function seedSampleOrder(vendorId: string, claimed = false) {
    const token = randomBytes(24).toString("base64url");
    await prisma.transaction.create({
      data: {
        vendorId,
        billNumber: `AWZ-20261204-${randomBytes(2).toString("hex")}`,
        subtotalPaise: 2000,
        totalPaise: 2000,
        paymentMethod: "UPI",
        paymentStatus: "PENDING",
        source: "STOREFRONT",
        fulfilmentType: "PICKUP",
        isSample: true,
        orderToken: token,
        customerName: "Sample Buyer",
        customerPhone: "+919199999001",
        paymentClaimedAt: claimed ? new Date() : null,
      },
    });
    return token;
  }

  function post(url: string, body: unknown) {
    return new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "vitest" },
      body: JSON.stringify(body),
    });
  }

  function nextReq(method: string, url: string, body?: unknown) {
    return new NextRequest(url, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  const txCount = (vendorId: string) => prisma.transaction.count({ where: { vendorId } });
  const slugParams = (slug: string) => ({ params: Promise.resolve({ slug }) });
  const tokenParams = (slug: string, token: string) => ({ params: Promise.resolve({ slug, token }) });

  async function expectDemoRefusal(res: Response) {
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(DEMO_BODY);
  }

  it("refuses a storefront (drop) order and writes nothing", async () => {
    const vendor = await seed({ isDemo: true });
    const drop = await seedDrop(vendor);
    const { POST } = await import("@/app/api/s/[slug]/orders/route");
    const before = await txCount(vendor.id);
    const res = await POST(
      post("http://x.test/o", { ...BUYER, dropId: drop.id, items: [{ dropItemId: drop.items[0]!.id, qty: 1 }] }),
      slugParams(vendor.slug),
    );
    await expectDemoRefusal(res);
    expect(await txCount(vendor.id)).toBe(before);
  });

  it("refuses a menu order and writes nothing", async () => {
    const vendor = await seed({ isDemo: true });
    const { POST } = await import("@/app/api/s/[slug]/menu-orders/route");
    const res = await POST(
      post("http://x.test/o", { ...BUYER, items: [{ menuItemId: vendor.menuItems[0]!.id, qty: 1 }] }),
      slugParams(vendor.slug),
    );
    await expectDemoRefusal(res);
    expect(await txCount(vendor.id)).toBe(0);
  });

  it("refuses to start or verify a Razorpay payment on a sample order", async () => {
    const vendor = await seed({ isDemo: true });
    const token = await seedSampleOrder(vendor.id);
    const start = await import("@/app/api/s/[slug]/orders/[token]/razorpay/route");
    await expectDemoRefusal(await start.POST(post("http://x.test/p", {}), tokenParams(vendor.slug, token)));
    const verify = await import("@/app/api/s/[slug]/orders/[token]/razorpay/verify/route");
    await expectDemoRefusal(
      await verify.POST(
        post("http://x.test/v", {
          razorpay_order_id: "order_test123",
          razorpay_payment_id: "pay_test123",
          razorpay_signature: "a".repeat(64),
        }),
        tokenParams(vendor.slug, token),
      ),
    );
    const row = await prisma.transaction.findFirstOrThrow({ where: { orderToken: token } });
    expect(row.razorpayOrderId).toBeNull();
    expect(row.paymentStatus).toBe("PENDING");
  });

  it("refuses an \"I've paid\" claim and a payment screenshot on a sample order", async () => {
    const vendor = await seed({ isDemo: true });
    const token = await seedSampleOrder(vendor.id);
    const utr = await import("@/app/api/s/[slug]/orders/[token]/utr/route");
    await expectDemoRefusal(await utr.POST(post("http://x.test/u", { upiRef: "" }), tokenParams(vendor.slug, token)));
    expect((await prisma.transaction.findFirstOrThrow({ where: { orderToken: token } })).paymentClaimedAt).toBeNull();

    const claimed = await seedSampleOrder(vendor.id, true);
    const proof = await import("@/app/api/s/[slug]/orders/[token]/payment-proof/route");
    const form = new FormData();
    form.set("file", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "pay.jpg", { type: "image/jpeg" }));
    const res = await proof.POST(
      new Request("http://x.test/proof", { method: "POST", body: form }),
      tokenParams(vendor.slug, claimed),
    );
    await expectDemoRefusal(res);
    expect((await prisma.transaction.findFirstOrThrow({ where: { orderToken: claimed } })).paymentProofUrl).toBeNull();
  });

  it("refuses a counter sale and writes nothing", async () => {
    const vendor = await seed({ isDemo: true });
    auth.vendor = vendor as Vendor;
    const { POST } = await import("@/app/api/transactions/route");
    const res = await POST(
      nextReq("POST", "http://x.test/api/transactions", {
        items: [{ menuItemId: vendor.menuItems[0]!.id, name: "Samosa", priceInPaise: 2000, qty: 1 }],
        subtotalPaise: 2000,
        taxPaise: 0,
        totalPaise: 2000,
        paymentMethod: "CASH",
        cashReceivedPaise: 2000,
      }),
    );
    await expectDemoRefusal(res);
    expect(await txCount(vendor.id)).toBe(0);
    expect(await prisma.billSequence.count({ where: { vendorId: vendor.id } })).toBe(0);
  });

  it("refuses Razorpay keys and Razorpay Connect", async () => {
    const vendor = await seed({ isDemo: true });
    auth.vendor = vendor as Vendor;
    const payments = await import("@/app/api/vendor/payments/route");
    const res = await payments.PUT(
      nextReq("PUT", "http://x.test/api/vendor/payments", {
        keyId: "rzp_test_abcdefghijklmn",
        keySecret: "s".repeat(24),
        webhookSecret: "w".repeat(24),
      }),
    );
    await expectDemoRefusal(res);

    const connect = await import("@/app/api/vendor/payments/razorpay/connect/route");
    const redirect = await connect.GET(nextReq("GET", "http://x.test/api/vendor/payments/razorpay/connect"));
    expect(redirect.status).toBe(303);
    expect(redirect.headers.get("location")).toContain("razorpay=demo_store");

    const settings = await prisma.vendorSettings.findUniqueOrThrow({ where: { vendorId: vendor.id } });
    expect(settings.razorpayKeyId).toBeNull();
    expect(settings.razorpayKeySecretEnc).toBeNull();
  });

  it("refuses a new UPI id or UPI QR, but other settings still save", async () => {
    const vendor = await seed({ isDemo: true });
    auth.vendor = vendor as Vendor;
    const vendorRoute = await import("@/app/api/vendor/route");
    await expectDemoRefusal(await vendorRoute.PATCH(nextReq("PATCH", "http://x.test/api/vendor", { upiId: "real@okaxis" })));
    expect((await prisma.vendor.findUniqueOrThrow({ where: { id: vendor.id } })).upiId).toBe("demo@upi");

    // Re-sending the id it already has, with another field, is not a new UPI id.
    const ok = await vendorRoute.PATCH(
      nextReq("PATCH", "http://x.test/api/vendor", { upiId: "demo@upi", tagline: "Fresh every Saturday" }),
    );
    expect(ok.status).toBe(200);

    const qr = await import("@/app/api/vendor/upi-qr/route");
    const form = new FormData();
    form.set("file", new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "qr.jpg", { type: "image/jpeg" }));
    await expectDemoRefusal(
      await qr.POST(new NextRequest("http://x.test/api/vendor/upi-qr", { method: "POST", body: form })),
    );
    expect((await prisma.vendor.findUniqueOrThrow({ where: { id: vendor.id } })).upiQrUrl).toBeNull();
  });

  it("treats an expired demo store as gone on the public surface (404)", async () => {
    const vendor = await seed({ isDemo: true, demoExpiresAt: new Date(Date.now() - MIN) });
    const token = await seedSampleOrder(vendor.id);

    const menu = await import("@/app/api/s/[slug]/menu-orders/route");
    const res = await menu.POST(
      post("http://x.test/o", { ...BUYER, items: [{ menuItemId: vendor.menuItems[0]!.id, qty: 1 }] }),
      slugParams(vendor.slug),
    );
    expect(res.status).toBe(404);
    const utr = await import("@/app/api/s/[slug]/orders/[token]/utr/route");
    expect((await utr.POST(post("http://x.test/u", { upiRef: "" }), tokenParams(vendor.slug, token))).status).toBe(404);

    const { loadStoreApp } = await import("@/lib/store-app-server");
    expect(await loadStoreApp(vendor.slug)).toBeNull();
    const { findStorefrontOrderForPayment } = await import("@/lib/storefront-razorpay");
    expect(await findStorefrontOrderForPayment(vendor.slug, token)).toBeNull();
    const { loadStorefrontProduct } = await import("@/lib/storefront-product");
    expect(await loadStorefrontProduct(vendor.slug, vendor.menuItems[0]!.id)).toBeNull();

    // A demo store whose expiry is still ahead is served (and still refuses orders).
    const live = await seed({ isDemo: true, demoExpiresAt: new Date(Date.now() + 60 * MIN) });
    expect(await loadStoreApp(live.slug)).not.toBeNull();
  });

  it("leaves a real store's orders as they were", async () => {
    const vendor = await seed({ isDemo: false });
    const menu = await import("@/app/api/s/[slug]/menu-orders/route");
    const res = await menu.POST(
      post("http://x.test/o", { ...BUYER, items: [{ menuItemId: vendor.menuItems[0]!.id, qty: 1 }] }),
      slugParams(vendor.slug),
    );
    expect(res.status).toBe(201);
    expect(await txCount(vendor.id)).toBe(1);

    const dropVendor = await seed({ isDemo: false });
    const drop = await seedDrop(dropVendor);
    const orders = await import("@/app/api/s/[slug]/orders/route");
    const dropRes = await orders.POST(
      post("http://x.test/o", { ...BUYER, dropId: drop.id, items: [{ dropItemId: drop.items[0]!.id, qty: 1 }] }),
      slugParams(dropVendor.slug),
    );
    expect(dropRes.status).toBe(201);
    const { orderToken } = ((await dropRes.json()) as { data: { orderToken: string } }).data;

    const utr = await import("@/app/api/s/[slug]/orders/[token]/utr/route");
    const claim = await utr.POST(post("http://x.test/u", { upiRef: "" }), tokenParams(dropVendor.slug, orderToken));
    expect(claim.status).toBe(200);
  });
});
