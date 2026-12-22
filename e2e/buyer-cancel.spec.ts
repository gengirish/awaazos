import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { createMenuItem, createVendorSession } from "./helpers/vendor";

/**
 * A buyer cancels their own order (POST /api/s/[slug]/orders/[token]/cancel,
 * lib/buyer-cancel.ts): only before the seller accepts it, with a reason.
 *
 * Writes real rows — run against a throwaway Postgres only (see CLAUDE.md).
 */

const JSON_HEADERS = { "Content-Type": "application/json" };

type BoardOrder = {
  id: string;
  customerName: string | null;
  paymentStatus: string;
  fulfilmentStatus: string;
  cancelledBy?: string | null;
  cancelReason?: string | null;
};

async function cashStore(page: Page): Promise<{ slug: string; itemId: string }> {
  const item = await createMenuItem(page, { name: "Ragi Laddu", priceInRupees: 150, category: "Sweets" });
  const res = await page.request.patch("/api/vendor", {
    data: { publishStorefront: true, acceptPayOnDelivery: true, menuFulfilmentMode: "PICKUP" },
    headers: JSON_HEADERS,
  });
  expect(res.status(), await res.text()).toBe(200);
  expect((await page.request.patch("/api/vendor", { data: { acceptMenuOrders: true } })).status()).toBe(200);
  const { vendor } = (await (await page.request.get("/api/vendor")).json()) as { vendor: { slug: string } };
  return { slug: vendor.slug, itemId: item.id };
}

async function placeOrder(request: APIRequestContext, slug: string, itemId: string, buyer: string): Promise<string> {
  const res = await request.post(`/api/s/${slug}/menu-orders`, {
    data: {
      items: [{ menuItemId: itemId, qty: 2 }],
      customerName: buyer,
      customerPhone: "+919848054321",
      fulfilmentType: "PICKUP",
      paymentMethod: "CASH",
    },
    headers: JSON_HEADERS,
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { data: { orderToken: string } }).data.orderToken;
}

async function boardOrder(page: Page, buyer: string): Promise<BoardOrder> {
  const list = (await (await page.request.get("/api/storefront-orders")).json()) as { data: BoardOrder[] };
  const order = list.data.find((o) => o.customerName === buyer);
  expect(order, `${buyer}'s order on the board`).toBeTruthy();
  return order!;
}

const cancel = (request: APIRequestContext, slug: string, token: string, body: unknown) =>
  request.post(`/api/s/${slug}/orders/${token}/cancel`, { data: body, headers: JSON_HEADERS });

test.describe("buyer cancels their own order", () => {
  test("an unpaid order cancels with a reason, once; the seller can't reopen it", async ({ page, request }) => {
    test.setTimeout(120_000);
    await createVendorSession(page, request, "buyer-cancel", "/orders");
    const { slug, itemId } = await cashStore(page);
    const token = await placeOrder(request, slug, itemId, "Asha Cancels");

    const res = await cancel(request, slug, token, { reason: "other", note: "Plans changed" });
    expect(res.status(), await res.text()).toBe(200);
    expect(((await res.json()) as { data: { cancelled: boolean } }).data.cancelled).toBe(true);
    expect(await boardOrder(page, "Asha Cancels")).toMatchObject({ fulfilmentStatus: "CANCELLED" });

    // Once only.
    expect((await cancel(request, slug, token, { reason: "mistake" })).status()).toBe(409);

    // The seller can't reopen what the buyer cancelled.
    const orderId = (await boardOrder(page, "Asha Cancels")).id;
    const reopen = await page.request.patch(`/api/storefront-orders/${orderId}`, {
      data: { action: "uncancel" },
      headers: JSON_HEADERS,
    });
    expect(reopen.status()).toBe(409);
    expect(((await reopen.json()) as { error: string }).error).toBe("buyer_cancelled");
  });

  test("the buyer cancels from their order page with a reason", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    await createVendorSession(page, request, "buyer-cancel-ui", "/orders");
    const { slug, itemId } = await cashStore(page);
    const token = await placeOrder(request, slug, itemId, "Kiran Taps Cancel");

    const buyer = await browser.newContext();
    try {
      const buyerPage = await buyer.newPage();
      await buyerPage.goto(`/s/${slug}/o/${token}`);
      await buyerPage.getByRole("button", { name: "Cancel order" }).click();

      const dialog = buyerPage.getByRole("dialog", { name: "Cancel this order?" });
      await expect(dialog).toBeVisible();
      // Keep my order is where focus lands, and confirm waits for a reason.
      await expect(dialog.getByRole("button", { name: "Keep my order" })).toBeFocused();
      const confirm = dialog.getByRole("button", { name: "Cancel order" });
      await expect(confirm).toBeDisabled();
      await dialog.getByLabel("Time or date doesn't suit me").check();
      await confirm.click();

      await expect(buyerPage.getByRole("heading", { name: "You cancelled this order" })).toBeVisible();
      await expect(buyerPage.getByText("Time or date doesn't suit me")).toBeVisible();
      await expect(buyerPage.getByRole("button", { name: "Cancel order" })).toHaveCount(0);
    } finally {
      await buyer.close();
    }
    expect(await boardOrder(page, "Kiran Taps Cancel")).toMatchObject({ fulfilmentStatus: "CANCELLED" });
  });

  test("once the seller accepts, the buyer can no longer cancel", async ({ page, request }) => {
    await createVendorSession(page, request, "buyer-cancel-accepted", "/orders");
    const { slug, itemId } = await cashStore(page);
    const token = await placeOrder(request, slug, itemId, "Ravi Accepted");

    const accept = await page.request.patch(`/api/storefront-orders/${(await boardOrder(page, "Ravi Accepted")).id}`, {
      data: { action: "confirm" },
      headers: JSON_HEADERS,
    });
    expect(accept.status(), await accept.text()).toBe(200);

    const res = await cancel(request, slug, token, { reason: "mistake" });
    expect(res.status()).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("already_accepted");
    expect(await boardOrder(page, "Ravi Accepted")).toMatchObject({ fulfilmentStatus: "CONFIRMED" });
  });

  test("a bad reason or body is 400; an unknown order or another store's slug is 404", async ({ page, request }) => {
    await createVendorSession(page, request, "buyer-cancel-refused", "/orders");
    const { slug, itemId } = await cashStore(page);
    const token = await placeOrder(request, slug, itemId, "Meera Refused");

    expect((await cancel(request, slug, token, { reason: "because" })).status()).toBe(400);
    expect((await cancel(request, slug, token, {})).status()).toBe(400);
    expect((await cancel(request, slug, token, { reason: "other", note: "x".repeat(201) })).status()).toBe(400);
    const notJson = await request.post(`/api/s/${slug}/orders/${token}/cancel`, {
      data: "not json",
      headers: { "Content-Type": "text/plain" },
    });
    expect(notJson.status()).toBe(400);

    expect((await cancel(request, slug, "x".repeat(32), { reason: "mistake" })).status()).toBe(404);
    expect((await cancel(request, "zz-no-such-store-e2e", token, { reason: "mistake" })).status()).toBe(404);

    // None of the refusals touched the order.
    expect(await boardOrder(page, "Meera Refused")).toMatchObject({ fulfilmentStatus: "PLACED" });
  });
});

test.describe("the store cancels with a reason the buyer sees", () => {
  test("the seller picks a reason in Cancel; the buyer's page says it", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    await createVendorSession(page, request, "seller-cancel-reason", "/orders");
    const { slug, itemId } = await cashStore(page);
    const token = await placeOrder(request, slug, itemId, "Meena Sold Out");

    await page.goto("/orders");
    const card = page.getByRole("article", { name: /Meena Sold Out/ });
    await card.getByRole("button", { name: /^More for/ }).click();
    await page.getByRole("dialog", { name: /Meena Sold Out.s order/ }).getByRole("button", { name: "Cancel order" }).click();

    const dialog = page.getByRole("dialog", { name: /Cancel Meena Sold Out.s order\?/ });
    await expect(dialog).toBeVisible();
    // A pickup order is never "Can't deliver there".
    await expect(dialog.getByLabel("Can't deliver there")).toHaveCount(0);
    await dialog.getByLabel("Sold out").check();
    await dialog.getByRole("button", { name: "Yes, cancel order" }).click();
    await expect(page.getByText("Order cancelled")).toBeVisible();
    expect(await boardOrder(page, "Meena Sold Out")).toMatchObject({
      fulfilmentStatus: "CANCELLED",
      cancelledBy: "seller",
      cancelReason: "sold_out",
    });

    const buyer = await browser.newContext();
    try {
      const buyerPage = await buyer.newPage();
      await buyerPage.goto(`/s/${slug}/o/${token}`);
      await expect(buyerPage.getByRole("heading", { name: "The store cancelled this order" })).toBeVisible();
      await expect(buyerPage.getByText("Sold out", { exact: true })).toBeVisible();
    } finally {
      await buyer.close();
    }
  });

  test("a reason that isn't on the seller's list is refused", async ({ page, request }) => {
    await createVendorSession(page, request, "seller-cancel-bad-reason", "/orders");
    const { slug, itemId } = await cashStore(page);
    await placeOrder(request, slug, itemId, "Nikhil Bad Reason");
    const res = await page.request.patch(`/api/storefront-orders/${(await boardOrder(page, "Nikhil Bad Reason")).id}`, {
      data: { action: "cancel", cancelReason: "because" },
      headers: JSON_HEADERS,
    });
    expect(res.status()).toBe(400);
    expect(await boardOrder(page, "Nikhil Bad Reason")).not.toMatchObject({ fulfilmentStatus: "CANCELLED" });
  });
});
