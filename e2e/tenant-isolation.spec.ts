import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import {
  CONTEXT_OPTIONS,
  createMenuItem,
  createVendorSession,
  type MenuItemRow,
  type TransactionCreated,
} from "./helpers/vendor";

/**
 * Enforces `.cursor/rules/tenant-isolation.mdc`:
 *
 *   "A staff member of Vendor A must never be able to read or write Vendor B's
 *    data even if they construct a request with B's IDs."
 *   "Asserts 404 (not 403) — don't leak existence."
 *
 * Every mutation route uses a compound `where: { id, vendorId }`, so a forged
 * ID resolves to zero rows and Prisma raises P2025 → 404.
 */
test.describe("tenant isolation", () => {
  let ctxA: BrowserContext;
  let ctxB: BrowserContext;
  let pageA: Page;
  let pageB: Page;

  test.beforeEach(async ({ browser, request }) => {
    ctxA = await browser.newContext(CONTEXT_OPTIONS);
    ctxB = await browser.newContext(CONTEXT_OPTIONS);
    pageA = await ctxA.newPage();
    pageB = await ctxB.newPage();

    await createVendorSession(pageA, request, "iso-a");
    await createVendorSession(pageB, request, "iso-b");
  });

  test.afterEach(async () => {
    await ctxA?.close();
    await ctxB?.close();
  });

  test("vendor B cannot update or delete vendor A's menu item (404, not 403)", async () => {
    const itemA = await createMenuItem(pageA, { name: "A Secret Samosa", priceInRupees: 15 });

    const patch = await pageB.request.patch(`/api/menu/${itemA.id}`, {
      data: { name: "hijacked" },
      headers: { "Content-Type": "application/json" },
    });
    expect(patch.status(), "cross-tenant PATCH must 404, never 403").toBe(404);

    const del = await pageB.request.delete(`/api/menu/${itemA.id}`);
    expect(del.status(), "cross-tenant DELETE must 404, never 403").toBe(404);

    // A's item must be untouched by B's attempts.
    const listA = await pageA.request.get("/api/menu");
    const bodyA = (await listA.json()) as { data: MenuItemRow[] };
    const stillThere = bodyA.data.find((i) => i.id === itemA.id);
    expect(stillThere?.name).toBe("A Secret Samosa");
    expect(stillThere?.isAvailable).toBe(true);
  });

  test("vendor B cannot delete (archive) vendor A's menu item, and A's delete leaves B alone", async () => {
    const itemA = await createMenuItem(pageA, { name: "A Archive Target", priceInRupees: 25 });
    const itemB = await createMenuItem(pageB, { name: "B Keeps This", priceInRupees: 30 });

    const del = await pageB.request.delete(`/api/menu/${itemA.id}`);
    expect(del.status(), "cross-tenant DELETE must 404, never 403").toBe(404);
    const listA = (await (await pageA.request.get("/api/menu")).json()) as { data: MenuItemRow[] };
    expect(listA.data.some((i) => i.id === itemA.id), "A's item is still on A's menu").toBe(true);

    // A deletes its own item; B's menu is untouched, and B still can't reach the archived row.
    expect((await pageA.request.delete(`/api/menu/${itemA.id}`)).status()).toBe(200);
    expect((await pageB.request.patch(`/api/menu/${itemA.id}`, { data: { isAvailable: true } })).status()).toBe(404);
    const listB = (await (await pageB.request.get("/api/menu")).json()) as { data: MenuItemRow[] };
    expect(listB.data.some((i) => i.id === itemB.id)).toBe(true);
  });

  test("vendor B's category rename never touches vendor A's items (0 updated)", async () => {
    const itemA = await createMenuItem(pageA, { name: "A Chaat Item", priceInRupees: 40, category: "Shared Name" });

    const renamed = await pageB.request.patch("/api/menu/categories", { data: { from: "Shared Name", to: "Hijacked" } });
    expect(renamed.status()).toBe(200);
    expect(await renamed.json()).toEqual({ data: { updated: 0 } });

    const listA = (await (await pageA.request.get("/api/menu")).json()) as { data: (MenuItemRow & { category: string })[] };
    expect(listA.data.find((i) => i.id === itemA.id)?.category).toBe("Shared Name");
  });

  test("vendor B cannot count or move vendor A's stock (404, not 403)", async () => {
    const itemA = await createMenuItem(pageA, { name: "A Stock Tee", priceInRupees: 499 });
    const tracked = await pageA.request.post(`/api/menu/${itemA.id}/stock`, { data: { set: 8 } });
    expect(tracked.status()).toBe(200);

    for (const data of [{ set: 0 }, { adjust: -5 }]) {
      const res = await pageB.request.post(`/api/menu/${itemA.id}/stock`, { data });
      expect(res.status(), `cross-tenant stock ${JSON.stringify(data)} must 404, never 403`).toBe(404);
    }
    const patch = await pageB.request.patch(`/api/menu/${itemA.id}`, { data: { stockQty: 0 } });
    expect(patch.status(), "cross-tenant stock PATCH must 404").toBe(404);

    const listA = await pageA.request.get("/api/menu");
    type StockRow = MenuItemRow & { stockQty: number | null; stockLeft: number | null };
    const rowA = ((await listA.json()) as { data: StockRow[] }).data.find((i) => i.id === itemA.id);
    expect(rowA?.stockQty).toBe(8);
    expect(rowA?.stockLeft).toBe(8);
  });

  test("vendor B cannot edit, count or borrow vendor A's sizes (404, not 403)", async () => {
    const itemA = await createMenuItem(pageA, { name: "A Sized Kurti", priceInRupees: 599 });
    const itemB = await createMenuItem(pageB, { name: "B Plain Kurti", priceInRupees: 599 });
    const put = await pageA.request.put(`/api/menu/${itemA.id}/variants`, {
      data: { variants: [{ label: "M", stockQty: 4 }] },
    });
    expect(put.status()).toBe(200);
    const [sizeA] = ((await put.json()) as { data: { id: string }[] }).data;

    const replace = await pageB.request.put(`/api/menu/${itemA.id}/variants`, { data: { variants: [] } });
    expect(replace.status(), "cross-tenant variants PUT must 404, never 403").toBe(404);
    // A's size id on B's own item: never moved over, never renamed.
    const borrow = await pageB.request.put(`/api/menu/${itemB.id}/variants`, {
      data: { variants: [{ id: sizeA.id, label: "hijacked" }] },
    });
    expect(borrow.status(), "a foreign variant id must 404").toBe(404);
    const countOwn = await pageB.request.post(`/api/menu/${itemB.id}/stock`, { data: { variantId: sizeA.id, set: 0 } });
    expect(countOwn.status(), "a foreign variant id on the stock route must 404").toBe(404);
    const countA = await pageB.request.post(`/api/menu/${itemA.id}/stock`, { data: { variantId: sizeA.id, adjust: -4 } });
    expect(countA.status(), "cross-tenant variant stock must 404").toBe(404);
    // A counter sale naming A's size is refused before anything is written.
    const sale = await pageB.request.post("/api/transactions", {
      data: {
        items: [{ menuItemId: itemA.id, variantId: sizeA.id, name: "A Sized Kurti – M", priceInPaise: 59900, qty: 4 }],
        subtotalPaise: 239600,
        taxPaise: 0,
        totalPaise: 239600,
        paymentMethod: "CASH",
        source: "MANUAL",
      },
    });
    expect(sale.status(), "a foreign size on a counter sale must be refused").toBe(400);

    const listA = await pageA.request.get("/api/menu");
    type SizedRow = MenuItemRow & { variants: { id: string; label: string; stockLeft: number | null }[] };
    const rowA = ((await listA.json()) as { data: SizedRow[] }).data.find((i) => i.id === itemA.id);
    expect(rowA?.variants).toMatchObject([{ id: sizeA.id, label: "M", stockLeft: 4 }]);
    const listB = await pageB.request.get("/api/menu");
    const rowB = ((await listB.json()) as { data: SizedRow[] }).data.find((i) => i.id === itemB.id);
    expect(rowB?.variants).toEqual([]);
  });

  test("vendor B cannot record or read vendor A's stock purchases (404, not 403)", async () => {
    const itemA = await createMenuItem(pageA, { name: "A Purchased Candle", priceInRupees: 299 });
    const itemB = await createMenuItem(pageB, { name: "B Candle", priceInRupees: 299 });
    await pageA.request.patch(`/api/menu/${itemA.id}`, { data: { stockQty: 5, costInRupees: 100 } });
    await pageB.request.patch(`/api/menu/${itemB.id}`, { data: { stockQty: 5 } });
    const own = await pageA.request.post(`/api/menu/${itemA.id}/purchases`, { data: { lines: [{ qty: 2 }] } });
    expect(own.status()).toBe(201);

    const receive = await pageB.request.post(`/api/menu/${itemA.id}/purchases`, {
      data: { lines: [{ qty: 50 }], costInRupees: 1 },
    });
    expect(receive.status(), "cross-tenant purchase must 404, never 403").toBe(404);
    const read = await pageB.request.get(`/api/menu/${itemA.id}/purchases`);
    expect(read.status(), "cross-tenant purchase list must 404").toBe(404);
    const ownList = await pageB.request.get(`/api/menu/${itemB.id}/purchases`);
    expect(((await ownList.json()) as { data: unknown[] }).data).toEqual([]);

    type CostedRow = MenuItemRow & { stockLeft: number | null; costInPaise: number | null };
    const listA = await pageA.request.get("/api/menu");
    const rowA = ((await listA.json()) as { data: CostedRow[] }).data.find((i) => i.id === itemA.id);
    expect(rowA).toMatchObject({ stockLeft: 7, costInPaise: 10000 });
    const purchasesA = await pageA.request.get(`/api/menu/${itemA.id}/purchases`);
    expect(((await purchasesA.json()) as { data: unknown[] }).data).toHaveLength(1);
  });

  test("vendor B's menu listing never contains vendor A's items", async () => {
    const itemA = await createMenuItem(pageA, { name: "A Only Chai", priceInRupees: 10 });
    await createMenuItem(pageB, { name: "B Only Coffee", priceInRupees: 20 });

    const listB = await pageB.request.get("/api/menu");
    const bodyB = (await listB.json()) as { data: MenuItemRow[] };

    expect(bodyB.data.some((i) => i.id === itemA.id)).toBe(false);
    expect(bodyB.data.some((i) => i.name === "A Only Chai")).toBe(false);
    expect(bodyB.data.some((i) => i.name === "B Only Coffee")).toBe(true);
  });

  test("vendor B cannot see, edit, switch off or delete vendor A's offer (404, not 403)", async () => {
    const itemA = await createMenuItem(pageA, { name: "A Offer Quiche", priceInRupees: 55 });
    const offer = {
      name: "A Weekly Plan",
      eligibility: "ALL",
      minQty: 4,
      percentBps: 1000,
    };
    const created = await pageA.request.post("/api/offers", { data: offer });
    expect(created.status()).toBe(201);
    const offerA = ((await created.json()) as { data: { id: string } }).data;

    const listB = await pageB.request.get("/api/offers");
    expect(listB.status()).toBe(200);
    expect(((await listB.json()) as { data: { id: string }[] }).data.some((o) => o.id === offerA.id)).toBe(false);

    const edit = await pageB.request.patch(`/api/offers/${offerA.id}`, { data: { ...offer, percentBps: 9000 } });
    expect(edit.status(), "cross-tenant offer edit must 404").toBe(404);
    const toggle = await pageB.request.patch(`/api/offers/${offerA.id}`, { data: { isActive: false } });
    expect(toggle.status(), "cross-tenant offer toggle must 404").toBe(404);
    const del = await pageB.request.delete(`/api/offers/${offerA.id}`);
    expect(del.status(), "cross-tenant offer delete must 404").toBe(404);

    // B cannot point an offer of its own at A's menu item either.
    const foreign = await pageB.request.post("/api/offers", {
      data: { ...offer, name: "B Borrowed", eligibility: "ITEMS", eligibleItemIds: [itemA.id] },
    });
    expect(foreign.status()).toBe(400);
    expect(await foreign.json()).toEqual({ error: "unknown_items" });

    // A's offer is untouched, and B's counter sale cannot claim it.
    const stillA = (await (await pageA.request.get("/api/offers")).json()) as {
      data: { id: string; percentBps: number; isActive: boolean }[];
    };
    expect(stillA.data.find((o) => o.id === offerA.id)).toMatchObject({ percentBps: 1000, isActive: true });

    const itemB = await createMenuItem(pageB, { name: "B Offer Quiche", priceInRupees: 55 });
    const saleB = await pageB.request.post("/api/transactions", {
      data: {
        items: [{ menuItemId: itemB.id, name: itemB.name, priceInPaise: itemB.priceInPaise, qty: 4 }],
        subtotalPaise: 22000,
        discountPaise: 2200,
        offerId: offerA.id,
        offerName: "A Weekly Plan",
        taxPaise: 0,
        totalPaise: 19800,
        paymentMethod: "CASH",
        source: "MANUAL",
      },
    });
    expect(saleB.status(), "a discount the server cannot reproduce is refused").toBe(400);
    expect(((await saleB.json()) as { code: string }).code).toBe("discount_mismatch");
  });

  test("vendor B's transaction list never contains vendor A's sales", async () => {
    const itemA = await createMenuItem(pageA, { name: "A Vada", priceInRupees: 20 });
    const saleA = await pageA.request.post("/api/transactions", {
      data: {
        items: [
          { menuItemId: itemA.id, name: itemA.name, priceInPaise: itemA.priceInPaise, qty: 1 },
        ],
        subtotalPaise: 2000,
        discountPaise: 0,
        taxPaise: 0,
        totalPaise: 2000,
        paymentMethod: "CASH",
        source: "MANUAL",
      },
      headers: { "Content-Type": "application/json" },
    });
    expect(saleA.status()).toBe(201);
    const saleABody = (await saleA.json()) as TransactionCreated;

    const listB = await pageB.request.get("/api/transactions");
    expect(listB.status()).toBe(200);
    const bodyB = (await listB.json()) as { items: { billNumber: string }[]; total: number };

    expect(bodyB.items.some((t) => t.billNumber === saleABody.transaction.billNumber)).toBe(false);
    expect(bodyB.total).toBe(0);
  });

  test("vendor B cannot undo vendor A's sale (404, not 403)", async () => {
    const itemA = await createMenuItem(pageA, { name: "A Undo Poha", priceInRupees: 25 });
    const clientRef = crypto.randomUUID();
    const saleA = await pageA.request.post("/api/transactions", {
      data: {
        items: [{ menuItemId: itemA.id, name: itemA.name, priceInPaise: itemA.priceInPaise, qty: 1 }],
        subtotalPaise: 2500,
        discountPaise: 0,
        taxPaise: 0,
        totalPaise: 2500,
        paymentMethod: "CASH",
        source: "MANUAL",
        clientRef,
      },
      headers: { "Content-Type": "application/json" },
    });
    expect(saleA.status()).toBe(201);

    const undoB = await pageB.request.post("/api/transactions/undo", {
      data: { clientRef },
      headers: { "Content-Type": "application/json" },
    });
    expect(undoB.status(), "cross-tenant undo must 404").toBe(404);

    // A's sale is untouched, and A can still undo it.
    const listA = (await (await pageA.request.get("/api/transactions")).json()) as { total: number };
    expect(listA.total).toBe(1);
    const undoA = await pageA.request.post("/api/transactions/undo", {
      data: { clientRef },
      headers: { "Content-Type": "application/json" },
    });
    expect(undoA.status()).toBe(200);
    const after = (await (await pageA.request.get("/api/transactions")).json()) as { total: number };
    expect(after.total).toBe(0);
  });

  test("vendor B cannot read vendor A's receipt (404, not 403)", async () => {
    const itemA = await createMenuItem(pageA, { name: "A Receipt Idli", priceInRupees: 30 });
    const saleA = await pageA.request.post("/api/transactions", {
      data: {
        items: [{ menuItemId: itemA.id, name: itemA.name, priceInPaise: itemA.priceInPaise, qty: 1 }],
        subtotalPaise: 3000,
        discountPaise: 0,
        taxPaise: 0,
        totalPaise: 3000,
        paymentMethod: "CASH",
        source: "MANUAL",
      },
      headers: { "Content-Type": "application/json" },
    });
    expect(saleA.status()).toBe(201);
    const { transaction } = (await saleA.json()) as TransactionCreated;

    const msg = await pageB.request.get(`/api/receipts/message?transactionId=${transaction.id}`);
    expect(msg.status(), "cross-tenant receipt text must 404").toBe(404);

    // B has no sales yet, so A's bill number matches nothing of B's.
    const print = await pageB.goto(`/receipts/${transaction.billNumber}`);
    expect(print?.status(), "cross-tenant print page must 404").toBe(404);
  });

  test("vendor B cannot render vendor A's drop story image (404, not 403)", async () => {
    const itemA = await createMenuItem(pageA, { name: "A Story Laddu", priceInRupees: 150 });
    // A draft two days out (IST) — the story route serves any drop of the caller's own vendor.
    const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
      new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
    );
    const created = await pageA.request.post("/api/drops", {
      data: {
        title: "A Story Drop",
        date: ymd,
        fulfilmentMode: "PICKUP",
        fulfilmentStart: "17:00",
        fulfilmentEnd: "19:00",
        closesAtDate: ymd,
        closesAtTime: "12:00",
        items: [{ menuItemId: itemA.id, priceInPaise: 15000 }],
      },
      headers: { "Content-Type": "application/json" },
    });
    expect(created.status()).toBe(201);
    const { data: dropA } = (await created.json()) as { data: { id: string } };

    const own = await pageA.request.get(`/api/drops/${dropA.id}/story-image`);
    expect(own.status()).toBe(200);
    expect(own.headers()["content-type"]).toContain("image/png");

    const cross = await pageB.request.get(`/api/drops/${dropA.id}/story-image`);
    expect(cross.status(), "cross-tenant story image must 404").toBe(404);

    // The AI version must miss before anything is spent.
    const crossAi = await pageB.request.post(`/api/drops/${dropA.id}/story-image`, {
      data: { prompt: "a wooden table" },
      headers: { "Content-Type": "application/json" },
    });
    expect(crossAi.status(), "cross-tenant AI story image must 404").toBe(404);
  });

  test("vendor B cannot bulk-act on vendor A's storefront order (reported not_found)", async ({ request }) => {
    // A opts in to "order from menu" (published storefront + pay on delivery).
    const settings = await pageA.request.patch("/api/vendor", {
      data: { publishStorefront: true, acceptPayOnDelivery: true, acceptMenuOrders: true },
      headers: { "Content-Type": "application/json" },
    });
    expect(settings.status()).toBe(200);
    const vendorRes = await pageA.request.get("/api/vendor");
    const { vendor } = (await vendorRes.json()) as { vendor: { slug: string } };
    const itemA = await createMenuItem(pageA, { name: "A Bulk Poha", priceInRupees: 40 });

    // A guest buyer (no session) places a menu order with A.
    const placed = await request.post(`/api/s/${vendor.slug}/menu-orders`, {
      data: {
        items: [{ menuItemId: itemA.id, qty: 1 }],
        customerName: "Iso Buyer",
        customerPhone: "+919848054321",
        fulfilmentType: "PICKUP",
        paymentMethod: "CASH",
      },
      headers: { "Content-Type": "application/json" },
    });
    expect(placed.status()).toBe(201);

    type Board = { data: { id: string; fulfilmentStatus: string; billNumber: string }[] };
    const boardA = (await (await pageA.request.get("/api/storefront-orders")).json()) as Board;
    expect(boardA.data).toHaveLength(1);
    const orderId = boardA.data[0].id;

    // The spoken alert's name lookup: A gets the first name only, B gets a 404.
    const bill = boardA.data[0].billNumber;
    const nameA = await pageA.request.get(`/api/storefront-orders/announce?bill=${bill}`);
    expect(nameA.status()).toBe(200);
    expect(await nameA.json()).toEqual({ data: { firstName: "Iso" } });
    const nameB = await pageB.request.get(`/api/storefront-orders/announce?bill=${bill}`);
    expect(nameB.status(), "cross-tenant name lookup must 404").toBe(404);

    // The payment-screenshot viewer: B gets the same 404 as "no screenshot" does for A.
    const proofB = await pageB.request.get(`/api/storefront-orders/${orderId}/payment-proof`);
    expect(proofB.status(), "cross-tenant payment screenshot must 404").toBe(404);
    const proofA = await pageA.request.get(`/api/storefront-orders/${orderId}/payment-proof`);
    expect(proofA.status()).toBe(404);

    // B forges a cancel-and-refund or an answer to a flagged payment: same 404, no Razorpay call.
    for (const body of [
      { action: "cancel", refund: "razorpay" },
      { action: "cancel", refund: "manual" },
      { action: "refund_payment_issue" },
      { action: "keep_payment_issue" },
    ]) {
      const forged = await pageB.request.patch(`/api/storefront-orders/${orderId}`, {
        data: body,
        headers: { "Content-Type": "application/json" },
      });
      expect(forged.status(), `cross-tenant ${body.action} must 404, never 403`).toBe(404);
    }

    // B forges a bulk confirm with A's order id: no existence leak, nothing changes.
    const bulkB = await pageB.request.post("/api/storefront-orders/bulk", {
      data: { orderIds: [orderId], action: "confirm" },
      headers: { "Content-Type": "application/json" },
    });
    expect(bulkB.status()).toBe(200);
    const bodyB = (await bulkB.json()) as {
      data: { succeeded: string[]; failed: { id: string; error: string }[]; orders: unknown[] };
    };
    expect(bodyB.data.succeeded).toEqual([]);
    expect(bodyB.data.failed).toEqual([{ id: orderId, error: "not_found" }]);
    expect(bodyB.data.orders).toEqual([]);

    // B's drop bulk route with a drop that isn't B's is a plain 404.
    const dropBulkB = await pageB.request.post("/api/drops/not-my-drop/orders/bulk", {
      data: { orderIds: [orderId], action: "confirm" },
      headers: { "Content-Type": "application/json" },
    });
    expect(dropBulkB.status()).toBe(404);

    const afterB = (await (await pageA.request.get("/api/storefront-orders")).json()) as Board;
    expect(afterB.data.find((o) => o.id === orderId)?.fulfilmentStatus).toBe("PLACED");

    // The same request from A succeeds — the miss above was tenancy, not a bad id.
    const bulkA = await pageA.request.post("/api/storefront-orders/bulk", {
      data: { orderIds: [orderId], action: "confirm" },
      headers: { "Content-Type": "application/json" },
    });
    expect(bulkA.status()).toBe(200);
    const bodyA = (await bulkA.json()) as { data: { succeeded: string[] } };
    expect(bodyA.data.succeeded).toEqual([orderId]);
  });

  test("vendor B's menu reorder never touches vendor A's items", async () => {
    const a1 = await createMenuItem(pageA, { name: "A First", priceInRupees: 10 });
    const a2 = await createMenuItem(pageA, { name: "A Second", priceInRupees: 20 });
    const b1 = await createMenuItem(pageB, { name: "B Only", priceInRupees: 30 });
    const own = await pageA.request.post("/api/menu/reorder", { data: { ids: [a1.id, a2.id] } });
    expect(((await own.json()) as { data: { updated: number } }).data.updated).toBe(2);

    // B sends A's ids (reversed) mixed with its own: only B's row counts.
    const cross = await pageB.request.post("/api/menu/reorder", { data: { ids: [a2.id, b1.id, a1.id] } });
    expect(cross.status()).toBe(200);
    expect(((await cross.json()) as { data: { updated: number } }).data.updated, "A's ids match nothing").toBe(1);

    const listA = (await (await pageA.request.get("/api/menu")).json()) as { data: MenuItemRow[] };
    expect(listA.data.map((i) => i.id)).toEqual([a1.id, a2.id]);
  });

  test("vendor B cannot read, edit, duplicate or delete vendor A's drop (404, not 403)", async () => {
    const itemA = await createMenuItem(pageA, { name: "A Drop Laddu", priceInRupees: 150 });
    const ymd = (days: number) =>
      new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86_400_000));
    const dropBody = {
      title: "A Private Drop",
      date: ymd(2),
      fulfilmentMode: "PICKUP",
      fulfilmentStart: "17:00",
      fulfilmentEnd: "19:00",
      closesAtDate: ymd(2),
      closesAtTime: "12:00",
      items: [{ menuItemId: itemA.id, priceInPaise: 15000 }],
    };
    const created = await pageA.request.post("/api/drops", { data: dropBody });
    expect(created.status()).toBe(201);
    const { data: dropA } = (await created.json()) as { data: { id: string } };

    expect((await pageB.request.get(`/api/drops/${dropA.id}`)).status(), "cross-tenant GET").toBe(404);
    // B's own item, so the body is valid for B and the drop lookup is what refuses.
    const itemB = await createMenuItem(pageB, { name: "B Own Laddu", priceInRupees: 120 });
    const bodyB = { ...dropBody, title: "hijacked", items: [{ menuItemId: itemB.id, priceInPaise: 12000 }] };
    expect(
      (await pageB.request.put(`/api/drops/${dropA.id}`, { data: bodyB })).status(),
      "cross-tenant PUT",
    ).toBe(404);
    expect(
      (await pageB.request.post(`/api/drops/${dropA.id}/duplicate`, { data: { date: ymd(3) } })).status(),
      "cross-tenant duplicate",
    ).toBe(404);
    expect((await pageB.request.delete(`/api/drops/${dropA.id}`)).status(), "cross-tenant DELETE").toBe(404);

    // B's own drop list never shows it; A's drop is untouched and A can still copy it.
    const listB = (await (await pageB.request.get("/api/drops")).json()) as { data: { id: string }[] };
    expect(listB.data.map((d) => d.id)).not.toContain(dropA.id);
    const stillA = (await (await pageA.request.get(`/api/drops/${dropA.id}`)).json()) as { data: { title: string } };
    expect(stillA.data.title).toBe("A Private Drop");
    const copy = await pageA.request.post(`/api/drops/${dropA.id}/duplicate`, { data: { date: ymd(3) } });
    expect(copy.status()).toBe(201);
    expect(((await copy.json()) as { data: { status: string } }).data.status).toBe("DRAFT");
  });

  test("each vendor's bill sequence is independent", async () => {
    const itemA = await createMenuItem(pageA, { name: "A Item", priceInRupees: 10 });
    const itemB = await createMenuItem(pageB, { name: "B Item", priceInRupees: 10 });

    const mk = (page: Page, item: MenuItemRow) =>
      page.request.post("/api/transactions", {
        data: {
          items: [
            { menuItemId: item.id, name: item.name, priceInPaise: item.priceInPaise, qty: 1 },
          ],
          subtotalPaise: 1000,
          discountPaise: 0,
          taxPaise: 0,
          totalPaise: 1000,
          paymentMethod: "CASH",
          source: "MANUAL",
        },
        headers: { "Content-Type": "application/json" },
      });

    const resA = await mk(pageA, itemA);
    const resB = await mk(pageB, itemB);
    const a = (await resA.json()) as TransactionCreated;
    const b = (await resB.json()) as TransactionCreated;

    // BillSequence is keyed (vendorId, date) — both vendors start at 0001 the
    // same day rather than sharing a counter.
    expect(a.transaction.billNumber.slice(-4)).toBe("0001");
    expect(b.transaction.billNumber.slice(-4)).toBe("0001");
  });

  test("vendor B cannot read, reorder, add or remove vendor A's item photos (404, not 403)", async () => {
    const itemA = await createMenuItem(pageA, { name: "A Photo Kurti", priceInRupees: 899 });

    const list = await pageB.request.get(`/api/menu/${itemA.id}/images`);
    expect(list.status(), "cross-tenant photo list must 404").toBe(404);
    const order = await pageB.request.put(`/api/menu/${itemA.id}/images/order`, { data: { order: ["cover"] } });
    expect(order.status(), "cross-tenant reorder must 404").toBe(404);
    const add = await pageB.request.post(`/api/menu/${itemA.id}/images`, {
      multipart: { file: { name: "x.png", mimeType: "image/png", buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) } },
    });
    expect(add.status(), "cross-tenant upload must 404 before any upload").toBe(404);
    // 503 when this server has no Blob token: the check before the write. With one, 404.
    const del = await pageB.request.delete(`/api/menu/${itemA.id}/images/cover`);
    expect([404, 503], "cross-tenant photo delete must never succeed or 403").toContain(del.status());

    const own = await pageA.request.get(`/api/menu/${itemA.id}/images`);
    expect(own.status()).toBe(200);
    expect(((await own.json()) as { data: unknown[] }).data).toEqual([]);
  });

  test("vendor B cannot set or remove vendor A's item cover photo (404, not 403)", async () => {
    const itemA = await createMenuItem(pageA, { name: "A Cover Cake", priceInRupees: 450 });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    // The file is checked first (a GIF is refused for anyone), then the owner, before any upload.
    const gif = await pageB.request.post(`/api/menu/${itemA.id}/image`, {
      multipart: { file: { name: "a.gif", mimeType: "image/gif", buffer: Buffer.from("GIF89a") } },
    });
    expect(gif.status()).toBe(400);
    const set = await pageB.request.post(`/api/menu/${itemA.id}/image`, {
      multipart: { file: { name: "x.png", mimeType: "image/png", buffer: png } },
    });
    expect(set.status(), "cross-tenant cover upload must 404 before any upload").toBe(404);
    const remove = await pageB.request.delete(`/api/menu/${itemA.id}/image`);
    expect(remove.status(), "cross-tenant cover delete must 404").toBe(404);
    // Removing a cover that isn't there is a no-op for the owner.
    const ownRemove = await pageA.request.delete(`/api/menu/${itemA.id}/image`);
    expect(ownRemove.status()).toBe(200);
    expect(await ownRemove.json()).toEqual({ success: true });
  });

  test("vendor B cannot list, edit, delete or link to vendor A's expenses or drop (404, not 403)", async () => {
    const ymd = (days: number) =>
      new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86_400_000));
    const itemA = await createMenuItem(pageA, { name: "A Expense Laddu", priceInRupees: 150 });
    const dropRes = await pageA.request.post("/api/drops", {
      data: {
        title: "A Expense Drop",
        date: ymd(2),
        fulfilmentMode: "PICKUP",
        fulfilmentStart: "17:00",
        fulfilmentEnd: "19:00",
        closesAtDate: ymd(2),
        closesAtTime: "12:00",
        items: [{ menuItemId: itemA.id, priceInPaise: 15000 }],
      },
    });
    expect(dropRes.status()).toBe(201);
    const { data: dropA } = (await dropRes.json()) as { data: { id: string } };

    const body = { amountInRupees: 1100, category: "gas_power", spentOn: ymd(0), note: "A cylinder", dropId: dropA.id };
    const created = await pageA.request.post("/api/expenses", { data: body });
    expect(created.status()).toBe(201);
    const expenseA = ((await created.json()) as { data: { id: string } }).data;

    const listB = await pageB.request.get("/api/expenses?period=all");
    expect(listB.status()).toBe(200);
    expect(((await listB.json()) as { data: { id: string }[] }).data.some((e) => e.id === expenseA.id)).toBe(false);

    expect((await pageB.request.get(`/api/expenses?dropId=${dropA.id}`)).status(), "cross-tenant drop list").toBe(404);
    expect((await pageB.request.patch(`/api/expenses/${expenseA.id}`, { data: { amountInRupees: 1 } })).status()).toBe(404);
    expect((await pageB.request.delete(`/api/expenses/${expenseA.id}`)).status(), "cross-tenant DELETE").toBe(404);

    // B cannot hang an expense of its own on A's drop (the reference reads as unknown, never as A's).
    const foreign = await pageB.request.post("/api/expenses", { data: { ...body, note: "B borrowed" } });
    expect(foreign.status()).toBe(400);
    expect(await foreign.json()).toEqual({ error: "drop_not_found" });

    // A's row is untouched and still listed for A, with its drop.
    const listA = (await (await pageA.request.get(`/api/expenses?dropId=${dropA.id}`)).json()) as {
      data: { id: string; amountPaise: number; dropId: string }[];
    };
    expect(listA.data).toHaveLength(1);
    expect(listA.data[0]).toMatchObject({ id: expenseA.id, amountPaise: 110000, dropId: dropA.id });
  });

  test("vendor A's product link never shows vendor B's item", async ({ browser }) => {
    const itemB = await createMenuItem(pageB, { name: "B Private Thali", priceInRupees: 120 });
    await createMenuItem(pageA, { name: "A Public Chai", priceInRupees: 20 });
    const publish = { data: { publishStorefront: true }, headers: { "Content-Type": "application/json" } };
    expect((await pageA.request.patch("/api/vendor", publish)).ok()).toBe(true);
    expect((await pageB.request.patch("/api/vendor", publish)).ok()).toBe(true);
    const slugA = ((await (await pageA.request.get("/api/vendor")).json()) as { vendor: { slug: string } }).vendor.slug;

    const anon = await browser.newContext(CONTEXT_OPTIONS);
    try {
      const page = await anon.newPage();
      const res = await page.goto(`/s/${slugA}/p/${itemB.id}`);
      // The store renders with a notice, never a 404 or 403 that would say whether the id exists.
      expect(res?.status()).toBe(200);
      await expect(page.getByRole("status").filter({ hasText: "isn't on sale right now" })).toBeVisible();
      await expect(page.getByText("A Public Chai")).toBeVisible();
      await expect(page.getByText("B Private Thali")).toHaveCount(0);
      await expect(page).not.toHaveTitle(/B Private Thali/);
      expect(await page.content()).not.toContain("B Private Thali");
    } finally {
      await anon.close();
    }
  });

  test("vendor B can neither read nor turn off vendor A's support access", async () => {
    const api = "/api/vendor/support-access";
    const on = await pageA.request.post(api, { data: { hours: 24 }, headers: { "Content-Type": "application/json" } });
    expect(on.status()).toBe(201);
    const slugA = ((await (await pageA.request.get("/api/vendor")).json()) as { vendor: { slug: string } }).vendor.slug;

    // B names A's store: requireVendorRole follows only B's own memberships, so both calls act on B.
    expect((await pageB.request.delete(`${api}?vendor=${slugA}`)).status()).toBe(200);
    const b = (await (await pageB.request.get(`${api}?vendor=${slugA}`)).json()) as { data: { grant: unknown } };
    expect(b.data.grant).toBeNull();

    const a = (await (await pageA.request.get(api)).json()) as { data: { grant: unknown } };
    expect(a.data.grant).not.toBeNull();
  });
});
