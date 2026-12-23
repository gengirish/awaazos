/**
 * "Order from menu" vendor side — DB integration test. Runs only with
 * DROPS_DB_TEST=1 against a THROWAWAY Postgres (never production); see
 * lib/__tests__/drops.db.test.ts for the docker / db push recipe.
 *
 *   DROPS_DB_TEST=1 AUTH_SECRET=dev-secret DATABASE_URL=postgresql://ci:ci@localhost:5434/awaazos?schema=public \
 *     npx vitest run lib/__tests__/storefront-orders.db.test.ts
 *
 * Drives the real route handlers (GET/PATCH /api/storefront-orders, the drop
 * PATCH route, PATCH /api/vendor) with requireVendorRole mocked to "signed in
 * as <vendor>". Orders are created with placeMenuOrder / placeStorefrontOrder.
 */
import { randomBytes } from "node:crypto";

import type { Vendor } from "@prisma/client";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const ENABLED = process.env.DROPS_DB_TEST === "1";

const auth = vi.hoisted(() => ({ vendor: null as unknown }));

vi.mock("@/lib/rbac", () => {
  class AuthError extends Error {
    constructor(
      public status: number,
      message: string,
    ) {
      super(message);
    }
  }
  return {
    AuthError,
    staffRoleAtLeast: () => true,
    requireVendorRole: vi.fn(async () => {
      if (!auth.vendor) throw new AuthError(401, "Unauthorized");
      return { user: {}, staff: { role: "OWNER" }, vendor: auth.vendor, setVendorCookie: null };
    }),
  };
});

type PrismaModule = typeof import("@/lib/prisma");

describe.skipIf(!ENABLED)("storefront (menu) orders — vendor side, DB integration", () => {
  let prisma: PrismaModule["prisma"];
  let menuOrders: typeof import("@/lib/menu-orders");
  let drops: typeof import("@/lib/drops");
  let buyerCancel: typeof import("@/lib/buyer-cancel-server");
  let listRoute: typeof import("@/app/api/storefront-orders/route");
  let itemRoute: typeof import("@/app/api/storefront-orders/[orderId]/route");
  let dropItemRoute: typeof import("@/app/api/drops/[id]/orders/[orderId]/route");
  let vendorRoute: typeof import("@/app/api/vendor/route");
  let todayStart: Date;
  const vendorIds: string[] = [];

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("storefront-orders.db.test refuses to run against a non-local DATABASE_URL");
    }
    ({ prisma } = await import("@/lib/prisma"));
    menuOrders = await import("@/lib/menu-orders");
    drops = await import("@/lib/drops");
    buyerCancel = await import("@/lib/buyer-cancel-server");
    listRoute = await import("@/app/api/storefront-orders/route");
    itemRoute = await import("@/app/api/storefront-orders/[orderId]/route");
    dropItemRoute = await import("@/app/api/drops/[id]/orders/[orderId]/route");
    vendorRoute = await import("@/app/api/vendor/route");
    todayStart = (await import("@/lib/billing-period")).getIstTodayStart();
  });

  afterAll(async () => {
    if (!prisma) return;
    if (vendorIds.length) {
      await prisma.receipt.deleteMany({ where: { vendorId: { in: vendorIds } } });
      await prisma.transaction.deleteMany({ where: { vendorId: { in: vendorIds } } });
      await prisma.vendor.deleteMany({ where: { id: { in: vendorIds } } }); // cascades the rest
    }
    await prisma.$disconnect();
  });

  async function seedVendor(settings: Record<string, unknown> = {}, upiId: string | null = "kitchen@upi") {
    const tag = randomBytes(5).toString("hex");
    const v = await prisma.vendor.create({
      data: {
        slug: `menu-orders-${tag}`,
        name: `Menu Orders ${tag}`,
        ownerName: "Test Owner",
        plan: "PRO",
        upiId,
        onboardingDone: true,
        settings: {
          create: { publishStorefront: true, acceptPayOnDelivery: true, acceptMenuOrders: true, ...settings },
        },
        menuItems: {
          create: [
            { name: "Samosa", priceInPaise: 2000 },
            { name: "Chai", priceInPaise: 1500 },
          ],
        },
      },
      include: { menuItems: { orderBy: { name: "asc" } } },
    });
    vendorIds.push(v.id);
    return v;
  }

  function menuOrder(
    v: Awaited<ReturnType<typeof seedVendor>>,
    paymentMethod: "UPI" | "CASH",
    fulfilmentType: "PICKUP" | "DELIVERY" = "PICKUP",
  ) {
    return menuOrders.placeMenuOrder({
      vendor: { id: v.id, plan: v.plan },
      settings: {
        acceptMenuOrders: true,
        acceptPayOnDelivery: true,
        menuFulfilmentMode: fulfilmentType,
        menuDeliveryFeePaise: 0,
      },
      items: [
        { menuItemId: v.menuItems[1]!.id, qty: 2 }, // Samosa ×2 = 4000
        { menuItemId: v.menuItems[0]!.id, qty: 1 }, // Chai ×1 = 1500
      ],
      customerName: "Meera",
      customerPhone: "+919876543210",
      fulfilmentType,
      deliveryAddress: fulfilmentType === "DELIVERY" ? "12 Lake Road" : null,
      paymentMethod,
    });
  }

  async function seedDropOrder(v: Awaited<ReturnType<typeof seedVendor>>) {
    const now = new Date();
    const drop = await prisma.drop.create({
      data: {
        vendorId: v.id,
        title: "Saturday Bakes",
        date: new Date(now.toISOString().slice(0, 10) + "T00:00:00.000Z"),
        fulfilmentMode: "PICKUP",
        fulfilmentStartsAt: new Date(now.getTime() + 2 * 86_400_000),
        fulfilmentEndsAt: new Date(now.getTime() + 2 * 86_400_000 + 3_600_000),
        closesAt: new Date(now.getTime() + 86_400_000),
        status: "OPEN",
        // Keep the everyday menu orderable alongside this drop — these tests
        // place menu orders after seeding it (see menu-visibility.db.test.ts).
        showEverydayMenu: true,
        items: { create: [{ menuItemId: v.menuItems[0]!.id, priceInPaise: 1500, sortOrder: 0 }] },
      },
      include: { items: true },
    });
    const r = await drops.placeStorefrontOrder({
      vendor: { id: v.id, plan: v.plan },
      acceptPayOnDelivery: true,
      dropId: drop.id,
      items: [{ dropItemId: drop.items[0]!.id, qty: 1 }],
      customerName: "Asha",
      customerPhone: "+919876543211",
      fulfilmentType: "PICKUP",
      paymentMethod: "CASH",
    });
    if (!r.ok) throw new Error(`drop order failed: ${r.error.code}`);
    return { drop, orderId: r.order.id };
  }

  const as = (v: Vendor | null) => {
    auth.vendor = v;
  };
  const getList = () => listRoute.GET(new NextRequest("http://localhost/api/storefront-orders"));
  const patchMenu = (orderId: string, action: string, extra: Record<string, unknown> = {}) =>
    itemRoute.PATCH(
      new NextRequest(`http://localhost/api/storefront-orders/${orderId}`, {
        method: "PATCH",
        body: JSON.stringify({ action, ...extra }),
      }),
      { params: Promise.resolve({ orderId }) },
    );
  const patchDrop = (dropId: string, orderId: string, action: string) =>
    dropItemRoute.PATCH(
      new NextRequest(`http://localhost/api/drops/${dropId}/orders/${orderId}`, {
        method: "PATCH",
        body: JSON.stringify({ action }),
      }),
      { params: Promise.resolve({ id: dropId, orderId }) },
    );
  const patchVendor = (body: unknown) =>
    vendorRoute.PATCH(
      new NextRequest("http://localhost/api/vendor", { method: "PATCH", body: JSON.stringify(body) }),
    );
  const summary = (vendorId: string) =>
    prisma.dailySummary.findUnique({ where: { vendorId_date: { vendorId, date: todayStart } } });

  it("GET lists this vendor's menu and drop orders together (no other tenants), in window", async () => {
    const a = await seedVendor();
    const b = await seedVendor();
    const cash = await menuOrder(a, "CASH");
    const upi = await menuOrder(a, "UPI");
    const other = await menuOrder(b, "CASH");
    if (!cash.ok || !upi.ok || !other.ok) throw new Error("seed failed");
    const { drop, orderId: dropOrderId } = await seedDropOrder(a);
    const { drop: otherDrop, orderId: otherDropOrderId } = await seedDropOrder(b);

    // Old orders: a delivered one falls out of the window, an open cash one stays.
    const oldDone = await menuOrder(a, "CASH");
    const oldOpen = await menuOrder(a, "CASH");
    if (!oldDone.ok || !oldOpen.ok) throw new Error("seed failed");
    const fiveDaysAgo = new Date(Date.now() - 5 * 86_400_000);
    await prisma.transaction.update({
      where: { id: oldDone.order.id },
      data: { createdAt: fiveDaysAgo, fulfilmentStatus: "DELIVERED" },
    });
    await prisma.transaction.update({ where: { id: oldOpen.order.id }, data: { createdAt: fiveDaysAgo } });

    as(a);
    const res = await getList();
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { id: string; dropId: string | null; createdAt: string }[];
      drops: { id: string; title: string }[];
      summary: { activeOrders: number };
      signal: number | null;
    };
    const ids = body.data.map((o) => o.id);
    expect(new Set(ids)).toEqual(new Set([cash.order.id, upi.order.id, oldOpen.order.id, dropOrderId]));
    expect(ids).not.toContain(other.order.id);
    expect(ids).not.toContain(otherDropOrderId);
    expect(ids).not.toContain(oldDone.order.id);
    expect(ids[ids.length - 1]).toBe(oldOpen.order.id); // newest first
    // Each order says which drop it belongs to, and the drop comes along for the picker.
    expect(body.data.find((o) => o.id === dropOrderId)?.dropId).toBe(drop.id);
    expect(body.data.find((o) => o.id === cash.order.id)?.dropId).toBeNull();
    expect(body.drops.map((d) => d.id)).toEqual([drop.id]);
    expect(body.drops.map((d) => d.id)).not.toContain(otherDrop.id);
    expect(body.summary.activeOrders).toBe(4);
    expect(body.signal).toBeNull(); // no KV in tests
  }, 20_000);

  it("GET ?drop= keeps a past drop and all its orders on the board; another vendor's id matches nothing", async () => {
    const a = await seedVendor();
    const b = await seedVendor();
    const { drop, orderId } = await seedDropOrder(a);
    const { drop: foreign, orderId: foreignOrderId } = await seedDropOrder(b);

    // Fulfilled a fortnight ago, its order delivered: off the board by default.
    const longAgo = new Date(Date.now() - 14 * 86_400_000);
    await prisma.drop.update({
      where: { id: drop.id },
      data: { status: "FULFILLED", closesAt: longAgo, fulfilmentStartsAt: longAgo, fulfilmentEndsAt: longAgo },
    });
    await prisma.transaction.update({
      where: { id: orderId },
      data: { createdAt: longAgo, fulfilmentStatus: "DELIVERED", paymentStatus: "PAID" },
    });

    type Body = { data: { id: string }[]; drops: { id: string }[] };
    const list = async (query = "") =>
      (await (
        await listRoute.GET(new NextRequest(`http://localhost/api/storefront-orders${query}`))
      ).json()) as Body;

    as(a);
    const plain = await list();
    expect(plain.data).toEqual([]);
    expect(plain.drops).toEqual([]);

    const pinned = await list(`?drop=${drop.id}`);
    expect(pinned.data.map((o) => o.id)).toEqual([orderId]);
    expect(pinned.drops.map((d) => d.id)).toEqual([drop.id]);

    const forged = await list(`?drop=${foreign.id}`);
    expect(forged.data.map((o) => o.id)).not.toContain(foreignOrderId);
    expect(forged.drops).toEqual([]);
  });

  it("PATCH is tenant- and drop-scoped: other vendor, drop order and unknown ids are 404", async () => {
    const a = await seedVendor();
    const b = await seedVendor();
    const o = await menuOrder(a, "CASH");
    if (!o.ok) throw new Error("seed failed");
    const { drop, orderId: dropOrderId } = await seedDropOrder(a);

    as(b);
    const cross = await patchMenu(o.order.id, "confirm");
    expect(cross.status).toBe(404);
    expect(await cross.json()).toEqual({ error: "Not found" });

    as(a);
    expect((await patchMenu(dropOrderId, "confirm")).status).toBe(404); // drop order via menu route
    expect((await patchMenu("nope", "confirm")).status).toBe(404);
    expect((await patchDrop(drop.id, o.order.id, "confirm")).status).toBe(404); // menu order via drop route
    expect((await patchMenu(o.order.id, "explode")).status).toBe(400);

    const still = await prisma.transaction.findFirstOrThrow({ where: { id: o.order.id } });
    expect(still.fulfilmentStatus).toBe("PLACED");
  });

  it("confirm → deliver on a cash order marks it paid and credits DailySummary once", async () => {
    const a = await seedVendor();
    const o = await menuOrder(a, "CASH");
    if (!o.ok) throw new Error("seed failed");
    as(a);

    const c = await patchMenu(o.order.id, "confirm");
    expect(c.status).toBe(200);
    expect(((await c.json()) as { data: { fulfilmentStatus: string } }).data.fulfilmentStatus).toBe("CONFIRMED");
    expect(await summary(a.id)).toBeNull(); // not paid yet → no revenue

    const d = await patchMenu(o.order.id, "deliver");
    expect(d.status).toBe(200);
    const delivered = ((await d.json()) as { data: { displayState: string; paymentStatus: string } }).data;
    expect(delivered.paymentStatus).toBe("PAID");
    expect(delivered.displayState).toBe("DELIVERED");

    // Repeats are rejected and never double-credit.
    expect((await patchMenu(o.order.id, "deliver")).status).toBe(409);
    expect((await patchMenu(o.order.id, "mark_paid")).status).toBe(409);
    const ds = await summary(a.id);
    expect(ds).toMatchObject({
      totalRevenuePaise: 5500,
      cashRevenuePaise: 5500,
      upiRevenuePaise: 0,
      totalTransactions: 1,
      totalItemsSold: 3,
    });
  });

  it("dispatch: a delivery order goes out with its rider, stays CONFIRMED and unpaid; pickups refuse it", async () => {
    const a = await seedVendor();
    const o = await menuOrder(a, "CASH", "DELIVERY");
    if (!o.ok) throw new Error("seed failed");
    as(a);

    // Straight from PLACED: sending it to a rider also confirms it.
    const res = await patchMenu(o.order.id, "dispatch", { riderName: "  Ramesh " });
    expect(res.status).toBe(200);
    const out = ((await res.json()) as { data: Record<string, unknown> }).data;
    expect(out).toMatchObject({ fulfilmentStatus: "CONFIRMED", paymentStatus: "PENDING", riderName: "Ramesh" });
    expect(typeof out.outForDeliveryAt).toBe("string");
    expect(await summary(a.id)).toBeNull(); // handing over is not getting paid

    // Sent again to someone else: restamped with the new rider.
    const again = await patchMenu(o.order.id, "dispatch", { riderName: "Suresh" });
    expect(((await again.json()) as { data: { riderName: string } }).data.riderName).toBe("Suresh");

    // Delivered from out-for-delivery as usual (cash collected → paid).
    const d = await patchMenu(o.order.id, "deliver");
    expect(((await d.json()) as { data: { paymentStatus: string } }).data.paymentStatus).toBe("PAID");
    expect((await patchMenu(o.order.id, "dispatch")).status).toBe(409);

    const pickup = await menuOrder(a, "CASH");
    if (!pickup.ok) throw new Error("seed failed");
    expect((await patchMenu(pickup.order.id, "dispatch")).status).toBe(409);

    // Another vendor can't send it out.
    const b = await seedVendor();
    const other = await menuOrder(b, "CASH", "DELIVERY");
    if (!other.ok) throw new Error("seed failed");
    expect((await patchMenu(other.order.id, "dispatch")).status).toBe(404);
  });

  it("mark_paid on a new order confirms it too, and credits revenue once", async () => {
    const a = await seedVendor();
    const o = await menuOrder(a, "UPI");
    if (!o.ok) throw new Error("seed failed");
    as(a);

    const res = await patchMenu(o.order.id, "mark_paid");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { fulfilmentStatus: string; paymentStatus: string } };
    expect(body.data).toMatchObject({ fulfilmentStatus: "CONFIRMED", paymentStatus: "PAID" });
    expect((await patchMenu(o.order.id, "confirm")).status).toBe(409);
    expect(await summary(a.id)).toMatchObject({ totalRevenuePaise: 5500, totalTransactions: 1 });
  });

  it("cancel on a paid UPI order reverses revenue and marks it REFUNDED", async () => {
    const a = await seedVendor();
    const o = await menuOrder(a, "UPI");
    if (!o.ok) throw new Error("seed failed");
    as(a);

    expect((await patchMenu(o.order.id, "mark_paid")).status).toBe(200);
    expect(await summary(a.id)).toMatchObject({ totalRevenuePaise: 5500, upiRevenuePaise: 5500, totalTransactions: 1 });

    const res = await patchMenu(o.order.id, "cancel");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { displayState: string; paymentStatus: string } };
    expect(body.data).toMatchObject({ displayState: "CANCELLED", paymentStatus: "REFUNDED" });
    expect(await summary(a.id)).toMatchObject({ totalRevenuePaise: 0, upiRevenuePaise: 0, totalTransactions: 0, totalItemsSold: 0 });
    expect((await patchMenu(o.order.id, "cancel")).status).toBe(409);
  });

  it("drop route behaviour is unchanged: frozen drop blocks confirm/cancel, allows mark_paid/deliver", async () => {
    const a = await seedVendor();
    const { drop, orderId } = await seedDropOrder(a);
    as(a);

    await prisma.drop.update({ where: { id: drop.id }, data: { status: "FROZEN" } });
    const frozen = await patchDrop(drop.id, orderId, "confirm");
    expect(frozen.status).toBe(409);
    expect(await frozen.json()).toEqual({ error: "drop_frozen" });
    expect((await patchDrop(drop.id, orderId, "cancel")).status).toBe(409);

    const del = await patchDrop(drop.id, orderId, "deliver");
    expect(del.status).toBe(200);
    expect(((await del.json()) as { data: { paymentStatus: string } }).data.paymentStatus).toBe("PAID");
    expect(await summary(a.id)).toMatchObject({ totalRevenuePaise: 1500, totalTransactions: 1 });

    // Another vendor can't touch it, and an unknown drop is a 404.
    const b = await seedVendor();
    as(b);
    expect((await patchDrop(drop.id, orderId, "undeliver")).status).toBe(404);
    as(a);
    expect((await patchDrop("no-such-drop", orderId, "undeliver")).status).toBe(404);
    expect((await patchDrop(drop.id, orderId, "undeliver")).status).toBe(200);
  });

  it("settings PATCH: turning menu orders on needs a published storefront and a payment method", async () => {
    const c = await seedVendor({ publishStorefront: false, acceptPayOnDelivery: false, acceptMenuOrders: false }, null);
    as(c);

    const notPublished = await patchVendor({ acceptMenuOrders: true });
    expect(notPublished.status).toBe(409);
    expect(await notPublished.json()).toEqual({ error: "storefront_not_published" });

    expect((await patchVendor({ publishStorefront: true })).status).toBe(200);
    const noPay = await patchVendor({ acceptMenuOrders: true });
    expect(noPay.status).toBe(409);
    expect(await noPay.json()).toEqual({ error: "no_payment_method" });

    // Same request can supply the missing payment method.
    expect((await patchVendor({ acceptMenuOrders: true, acceptPayOnDelivery: true })).status).toBe(200);

    expect((await patchVendor({ menuDeliveryFeePaise: 100_001 })).status).toBe(400);
    expect((await patchVendor({ menuDeliveryFeePaise: 25.5 })).status).toBe(400);
    const ok = await patchVendor({ menuFulfilmentMode: "BOTH", menuDeliveryFeePaise: 3000, menuPickupNote: " Gate 2 " });
    expect(ok.status).toBe(200);
    const okBody = (await ok.json()) as { vendor: { settings: Record<string, unknown> } };
    expect(okBody.vendor.settings).not.toHaveProperty("razorpayKeySecretEnc");
    expect(okBody.vendor.settings).not.toHaveProperty("razorpayWebhookSecretEnc");

    const s = await prisma.vendorSettings.findUniqueOrThrow({ where: { vendorId: c.id } });
    expect(s).toMatchObject({
      acceptMenuOrders: true,
      publishStorefront: true,
      menuFulfilmentMode: "BOTH",
      menuDeliveryFeePaise: 3000,
      menuPickupNote: "Gate 2",
    });

    // Turning it off is always allowed; clearing the note stores null.
    expect((await patchVendor({ acceptMenuOrders: false, menuPickupNote: "" })).status).toBe(200);
    expect(await prisma.vendorSettings.findUniqueOrThrow({ where: { vendorId: c.id } })).toMatchObject({
      acceptMenuOrders: false,
      menuPickupNote: null,
    });
  });

  it("settings PATCH: a store still in first-run setup may turn menu orders on before publishing, not without a way to pay", async () => {
    const d = await seedVendor({ publishStorefront: false, acceptPayOnDelivery: false, acceptMenuOrders: false }, null);
    as(await prisma.vendor.update({ where: { id: d.id }, data: { onboardingDone: false } }));

    const noPay = await patchVendor({ acceptMenuOrders: true });
    expect(noPay.status).toBe(409);
    expect(await noPay.json()).toEqual({ error: "no_payment_method" });

    expect((await patchVendor({ acceptMenuOrders: true, acceptPayOnDelivery: true })).status).toBe(200);
    const s = await prisma.vendorSettings.findUniqueOrThrow({ where: { vendorId: d.id } });
    expect(s).toMatchObject({ acceptMenuOrders: true, publishStorefront: false });
  });

  // ─── Fix status: mark_unpaid and uncancel (lib/drops.ts) ──────────

  const row = (id: string) =>
    prisma.transaction.findUniqueOrThrow({
      where: { id },
      select: { fulfilmentStatus: true, paymentStatus: true, paidAt: true, cancelledAt: true },
    });
  const errorOf = async (res: Response) => ((await res.json()) as { error?: string }).error;

  it("mark_unpaid reverses exactly what mark_paid booked, once; never a Razorpay payment", async () => {
    const v = await seedVendor();
    const placed = await menuOrder(v, "UPI");
    if (!placed.ok) throw new Error("seed failed");
    const id = placed.order.id;
    as(v);

    expect((await patchMenu(id, "mark_paid")).status).toBe(200);
    expect(await summary(v.id)).toMatchObject({
      totalRevenuePaise: 5500,
      totalTransactions: 1,
      totalItemsSold: 3,
      upiRevenuePaise: 5500,
    });

    const undo = await patchMenu(id, "mark_unpaid");
    expect(undo.status).toBe(200);
    expect(await row(id)).toMatchObject({ paymentStatus: "PENDING", paidAt: null, fulfilmentStatus: "CONFIRMED" });
    expect(await summary(v.id)).toMatchObject({
      totalRevenuePaise: 0,
      totalTransactions: 0,
      totalItemsSold: 0,
      upiRevenuePaise: 0,
    });

    // Twice is a 409, and the summary is not reversed again.
    expect((await patchMenu(id, "mark_unpaid")).status).toBe(409);
    expect(await summary(v.id)).toMatchObject({ totalRevenuePaise: 0, totalTransactions: 0 });

    // Paid through Razorpay: Razorpay's record, not the seller's to take back.
    await prisma.transaction.update({
      where: { id },
      data: { paymentStatus: "PAID", paidAt: new Date(), razorpayPaymentId: "pay_test" },
    });
    const online = await patchMenu(id, "mark_unpaid");
    expect(online.status).toBe(409);
    expect(await errorOf(online)).toBe("paid_online");
    expect((await row(id)).paymentStatus).toBe("PAID");
  }, 20_000);

  it("uncancel restores a paid order exactly (PAID, revenue back); a Razorpay-paid one stays closed", async () => {
    const v = await seedVendor();
    const placed = await menuOrder(v, "UPI");
    if (!placed.ok) throw new Error("seed failed");
    const id = placed.order.id;
    as(v);

    expect((await patchMenu(id, "mark_paid")).status).toBe(200);
    expect((await patchMenu(id, "cancel")).status).toBe(200);
    expect(await row(id)).toMatchObject({ fulfilmentStatus: "CANCELLED", paymentStatus: "REFUNDED" });
    expect(await summary(v.id)).toMatchObject({ totalRevenuePaise: 0, totalTransactions: 0 });

    expect((await patchMenu(id, "uncancel")).status).toBe(200);
    expect(await row(id)).toMatchObject({ fulfilmentStatus: "CONFIRMED", paymentStatus: "PAID", cancelledAt: null });
    expect(await summary(v.id)).toMatchObject({ totalRevenuePaise: 5500, totalTransactions: 1, totalItemsSold: 3 });
    // Not cancelled any more: a second reopen is a 409.
    expect((await patchMenu(id, "uncancel")).status).toBe(409);

    const rzp = await menuOrder(v, "UPI");
    if (!rzp.ok) throw new Error("seed failed");
    await prisma.transaction.update({
      where: { id: rzp.order.id },
      data: { fulfilmentStatus: "CANCELLED", paymentStatus: "REFUNDED", paidAt: new Date(), razorpayPaymentId: "pay_x" },
    });
    const refused = await patchMenu(rzp.order.id, "uncancel");
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe("paid_online");
  }, 20_000);

  it("uncancel on a menu order: refused out_of_stock while its stock went to another order", async () => {
    const v = await seedVendor();
    const samosa = v.menuItems[1]!;
    // 2 on the shelf, counted before any order.
    await prisma.menuItem.update({
      where: { id: samosa.id },
      data: { stockQty: 2, stockCountedAt: new Date(Date.now() - 60_000) },
    });
    const first = await menuOrder(v, "CASH"); // takes both samosas
    if (!first.ok) throw new Error("seed failed");
    as(v);
    expect((await patchMenu(first.order.id, "cancel")).status).toBe(200);
    expect(await row(first.order.id)).toMatchObject({ fulfilmentStatus: "CANCELLED", paymentStatus: "PENDING" });

    const second = await menuOrder(v, "CASH"); // the freed samosas sell again
    if (!second.ok) throw new Error("seed failed");

    const refused = await patchMenu(first.order.id, "uncancel");
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe("out_of_stock");
    expect((await row(first.order.id)).fulfilmentStatus).toBe("CANCELLED");

    // Once the stock is free again it reopens, unpaid and accepted.
    expect((await patchMenu(second.order.id, "cancel")).status).toBe(200);
    expect((await patchMenu(first.order.id, "uncancel")).status).toBe(200);
    expect(await row(first.order.id)).toMatchObject({
      fulfilmentStatus: "CONFIRMED",
      paymentStatus: "PENDING",
      cancelledAt: null,
    });
  }, 20_000);

  it("uncancel on a drop order: refused sold_out past the drop's cap; not on a frozen drop", async () => {
    const v = await seedVendor();
    const now = new Date();
    const drop = await prisma.drop.create({
      data: {
        vendorId: v.id,
        title: "One tray",
        date: new Date(now.toISOString().slice(0, 10) + "T00:00:00.000Z"),
        fulfilmentMode: "PICKUP",
        fulfilmentStartsAt: new Date(now.getTime() + 2 * 86_400_000),
        fulfilmentEndsAt: new Date(now.getTime() + 2 * 86_400_000 + 3_600_000),
        closesAt: new Date(now.getTime() + 86_400_000),
        status: "OPEN",
        items: { create: [{ menuItemId: v.menuItems[0]!.id, priceInPaise: 1500, sortOrder: 0, maxQty: 1 }] },
      },
      include: { items: true },
    });
    const order = async () => {
      const r = await drops.placeStorefrontOrder({
        vendor: { id: v.id, plan: v.plan },
        acceptPayOnDelivery: true,
        dropId: drop.id,
        items: [{ dropItemId: drop.items[0]!.id, qty: 1 }],
        customerName: "Asha",
        customerPhone: "+919876543211",
        fulfilmentType: "PICKUP",
        paymentMethod: "CASH",
      });
      if (!r.ok) throw new Error(`drop order failed: ${r.error.code}`);
      return r.order.id;
    };
    const a = await order();
    as(v);
    expect((await patchDrop(drop.id, a, "cancel")).status).toBe(200);
    const b = await order(); // the one slot goes to someone else

    const refused = await patchDrop(drop.id, a, "uncancel");
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe("sold_out");

    expect((await patchDrop(drop.id, b, "cancel")).status).toBe(200);
    await prisma.drop.update({ where: { id: drop.id }, data: { status: "FROZEN" } });
    const frozen = await patchDrop(drop.id, a, "uncancel");
    expect(frozen.status).toBe(409);
    expect(await errorOf(frozen)).toBe("drop_frozen");

    await prisma.drop.update({ where: { id: drop.id }, data: { status: "OPEN" } });
    expect((await patchDrop(drop.id, a, "uncancel")).status).toBe(200);
    expect((await row(a)).fulfilmentStatus).toBe("CONFIRMED");
    // Holding its slot again: the drop is full.
    const remaining = await drops.remainingByDropItem(prisma, v.id, drop);
    expect(remaining.get(drop.items[0]!.id)).toBe(0);
  }, 20_000);
  // ─── Buyer cancel (lib/buyer-cancel-server.ts) ─────────────────────
  it("buyer cancel: a PLACED unpaid order is CANCELLED by the buyer with the reason; the seller can't reopen it", async () => {
    const v = await seedVendor();
    const placed = await menuOrder(v, "CASH");
    if (!placed.ok) throw new Error("seed failed");
    const id = placed.order.id;
    const token = (await prisma.transaction.findUniqueOrThrow({ where: { id }, select: { orderToken: true } })).orderToken!;

    const r = await buyerCancel.cancelOrderAsBuyer({ slug: v.slug, orderToken: token, reason: "other", note: "Plans changed" });
    expect(r).toMatchObject({ ok: true, vendorId: v.id });
    expect(await prisma.transaction.findUniqueOrThrow({ where: { id } })).toMatchObject({
      fulfilmentStatus: "CANCELLED",
      cancelledBy: "buyer",
      cancelReason: "other",
      cancelNote: "Plans changed",
    });

    // Once only.
    const again = await buyerCancel.cancelOrderAsBuyer({ slug: v.slug, orderToken: token, reason: "mistake", note: null });
    expect(again).toEqual({ ok: false, error: "not_cancellable" });

    // The seller can't reopen what the buyer cancelled.
    as(v);
    const reopen = await patchMenu(id, "uncancel");
    expect(reopen.status).toBe(409);
    expect(((await reopen.json()) as { error: string }).error).toBe("buyer_cancelled");
  }, 20_000);

  it("buyer cancel: an accepted order answers already_accepted, a claimed one not_cancellable", async () => {
    const v = await seedVendor();
    const accepted = await menuOrder(v, "CASH");
    const claimed = await menuOrder(v, "UPI");
    if (!accepted.ok || !claimed.ok) throw new Error("seed failed");
    const tokenOf = async (id: string) =>
      (await prisma.transaction.findUniqueOrThrow({ where: { id }, select: { orderToken: true } })).orderToken!;

    await prisma.transaction.update({ where: { id: accepted.order.id }, data: { fulfilmentStatus: "CONFIRMED" } });
    expect(
      await buyerCancel.cancelOrderAsBuyer({ slug: v.slug, orderToken: await tokenOf(accepted.order.id), reason: "mistake", note: null }),
    ).toEqual({ ok: false, error: "already_accepted" });

    await prisma.transaction.update({ where: { id: claimed.order.id }, data: { paymentClaimedAt: new Date() } });
    expect(
      await buyerCancel.cancelOrderAsBuyer({ slug: v.slug, orderToken: await tokenOf(claimed.order.id), reason: "mistake", note: null }),
    ).toEqual({ ok: false, error: "not_cancellable" });

    // Another store's slug never finds it.
    const other = await seedVendor();
    expect(
      await buyerCancel.cancelOrderAsBuyer({ slug: other.slug, orderToken: await tokenOf(claimed.order.id), reason: "mistake", note: null }),
    ).toEqual({ ok: false, error: "not_found" });
  }, 20_000);

  // ─── Seller cancel reason (lib/seller-cancel.ts) ───────────────────
  it("seller cancel: the optional reason is stored as the seller's; reopen clears it; a bad code is 400", async () => {
    const v = await seedVendor();
    const placed = await menuOrder(v, "CASH");
    const bare = await menuOrder(v, "CASH");
    if (!placed.ok || !bare.ok) throw new Error("seed failed");
    const id = placed.order.id;
    const rec = (txId: string) => prisma.transaction.findUniqueOrThrow({ where: { id: txId } });
    as(v);

    const bad = await patchMenu(id, "cancel", { cancelReason: "mistake" }); // a buyer code
    expect(bad.status).toBe(400);
    expect((await rec(id)).fulfilmentStatus).not.toBe("CANCELLED");

    const res = await patchMenu(id, "cancel", { cancelReason: "sold_out" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { cancelReason: string | null } }).data.cancelReason).toBe("sold_out");
    expect(await prisma.transaction.findUniqueOrThrow({ where: { id } })).toMatchObject({
      fulfilmentStatus: "CANCELLED",
      cancelledBy: "seller",
      cancelReason: "sold_out",
      cancelNote: null,
    });

    // A reason only ever goes with cancel.
    expect((await patchMenu(bare.order.id, "confirm", { cancelReason: "sold_out" })).status).toBe(200);
    expect((await rec(bare.order.id)).cancelReason).toBeNull();

    // Without one, a cancel stores none (the old behaviour).
    expect((await patchMenu(bare.order.id, "cancel")).status).toBe(200);
    expect(await rec(bare.order.id)).toMatchObject({ cancelledBy: "seller", cancelReason: null });

    expect((await patchMenu(id, "uncancel")).status).toBe(200);
    expect(await rec(id)).toMatchObject({ fulfilmentStatus: "CONFIRMED", cancelledBy: null, cancelReason: null });
  }, 20_000);

  // ─── Cancel request (lib/cancel-request-server.ts) ─────────────────
  it("cancel request: an accepted order records the request once; other states refuse", async () => {
    const v = await seedVendor();
    const accepted = await menuOrder(v, "CASH");
    const unpaid = await menuOrder(v, "CASH");
    const delivered = await menuOrder(v, "CASH");
    if (!accepted.ok || !unpaid.ok || !delivered.ok) throw new Error("seed failed");
    const tokenOf = async (id: string) =>
      (await prisma.transaction.findUniqueOrThrow({ where: { id }, select: { orderToken: true } })).orderToken!;
    const { requestCancelAsBuyer } = await import("@/lib/cancel-request-server");

    await prisma.transaction.update({ where: { id: accepted.order.id }, data: { fulfilmentStatus: "CONFIRMED" } });
    const token = await tokenOf(accepted.order.id);
    const r = await requestCancelAsBuyer({ slug: v.slug, orderToken: token, reason: "timing", note: null });
    expect(r).toMatchObject({ ok: true, vendorId: v.id });
    const row = await prisma.transaction.findUniqueOrThrow({ where: { id: accepted.order.id } });
    expect(row.cancelRequestedAt).toBeTruthy();
    expect(row).toMatchObject({ cancelRequestReason: "timing", cancelRequestNote: null, cancelRequestKeptAt: null });
    expect(row.fulfilmentStatus).toBe("CONFIRMED");

    expect(await requestCancelAsBuyer({ slug: v.slug, orderToken: token, reason: "other", note: "again" })).toEqual({
      ok: false,
      error: "already_requested",
    });

    // The buyer can still cancel this one themselves.
    expect(
      await requestCancelAsBuyer({ slug: v.slug, orderToken: await tokenOf(unpaid.order.id), reason: "timing", note: null }),
    ).toEqual({ ok: false, error: "can_cancel" });

    // Handed over: nothing to cancel.
    await prisma.transaction.update({ where: { id: delivered.order.id }, data: { fulfilmentStatus: "DELIVERED" } });
    expect(
      await requestCancelAsBuyer({ slug: v.slug, orderToken: await tokenOf(delivered.order.id), reason: "timing", note: null }),
    ).toEqual({ ok: false, error: "not_requestable" });

    // Another store's slug never finds it.
    const other = await seedVendor();
    expect(await requestCancelAsBuyer({ slug: other.slug, orderToken: token, reason: "timing", note: null })).toEqual({
      ok: false,
      error: "not_found",
    });
  }, 30_000);

  it("cancel request: the seller cancelling an open request can't reopen it; a kept one can be reopened", async () => {
    const v = await seedVendor();
    const open = await menuOrder(v, "CASH");
    const kept = await menuOrder(v, "CASH");
    if (!open.ok || !kept.ok) throw new Error("seed failed");
    const now = new Date();
    await prisma.transaction.update({
      where: { id: open.order.id },
      data: { fulfilmentStatus: "CONFIRMED", cancelRequestedAt: now, cancelRequestReason: "timing" },
    });
    await prisma.transaction.update({
      where: { id: kept.order.id },
      data: { fulfilmentStatus: "CONFIRMED", cancelRequestedAt: now, cancelRequestReason: "timing", cancelRequestKeptAt: now },
    });
    as(v);

    expect((await patchMenu(open.order.id, "cancel")).status).toBe(200);
    const reopen = await patchMenu(open.order.id, "uncancel");
    expect(reopen.status).toBe(409);
    expect(((await reopen.json()) as { error: string }).error).toBe("buyer_cancelled");

    expect((await patchMenu(kept.order.id, "cancel")).status).toBe(200);
    expect((await patchMenu(kept.order.id, "uncancel")).status).toBe(200);
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: kept.order.id } })).fulfilmentStatus).toBe("CONFIRMED");
  }, 30_000);
});
