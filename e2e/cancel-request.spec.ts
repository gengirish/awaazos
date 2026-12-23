import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { createMenuItem, createVendorSession } from "./helpers/vendor";

/**
 * A buyer asks the store to cancel an order they can no longer cancel themselves
 * (POST /api/s/[slug]/orders/[token]/cancel-request, lib/cancel-request.ts), and the
 * seller answers on the board: Cancel order or Keep order.
 *
 * Writes real rows — run against a throwaway Postgres only (see CLAUDE.md).
 */

const JSON_HEADERS = { "Content-Type": "application/json" };

type BoardOrder = {
  id: string;
  customerName: string | null;
  fulfilmentStatus: string;
  cancelledBy?: string | null;
  cancelReason?: string | null;
  cancelRequestedAt?: string | null;
  cancelRequestReason?: string | null;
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

async function accept(page: Page, buyer: string): Promise<void> {
  const res = await page.request.patch(`/api/storefront-orders/${(await boardOrder(page, buyer)).id}`, {
    data: { action: "confirm" },
    headers: JSON_HEADERS,
  });
  expect(res.status(), await res.text()).toBe(200);
}

const requestCancel = (request: APIRequestContext, slug: string, token: string, body: unknown) =>
  request.post(`/api/s/${slug}/orders/${token}/cancel-request`, { data: body, headers: JSON_HEADERS });

test.describe("buyer asks the store to cancel", () => {
  test("after accept, one request with a reason; the board shows it", async ({ page, request }) => {
    test.setTimeout(120_000);
    await createVendorSession(page, request, "cancel-request-api", "/orders");
    const { slug, itemId } = await cashStore(page);
    const token = await placeOrder(request, slug, itemId, "Asha Asks");
    await accept(page, "Asha Asks");

    const res = await requestCancel(request, slug, token, { reason: "timing" });
    expect(res.status(), await res.text()).toBe(200);
    expect(((await res.json()) as { data: { requested: boolean } }).data.requested).toBe(true);

    const again = await requestCancel(request, slug, token, { reason: "mistake" });
    expect(again.status()).toBe(409);
    expect(((await again.json()) as { error: string }).error).toBe("already_requested");

    const order = await boardOrder(page, "Asha Asks");
    expect(order.cancelRequestedAt).toBeTruthy();
    expect(order.cancelRequestReason).toBe("timing");
    expect(order.fulfilmentStatus).toBe("CONFIRMED");
  });

  test("an unaccepted order says can_cancel; a bad reason is 400; an unknown order is 404", async ({ page, request }) => {
    await createVendorSession(page, request, "cancel-request-refused", "/orders");
    const { slug, itemId } = await cashStore(page);
    const token = await placeOrder(request, slug, itemId, "Meera Too Early");

    const early = await requestCancel(request, slug, token, { reason: "timing" });
    expect(early.status()).toBe(409);
    expect(((await early.json()) as { error: string }).error).toBe("can_cancel");

    expect((await requestCancel(request, slug, token, { reason: "because" })).status()).toBe(400);
    expect((await requestCancel(request, slug, token, {})).status()).toBe(400);
    expect((await requestCancel(request, slug, "x".repeat(32), { reason: "timing" })).status()).toBe(404);
    expect((await requestCancel(request, "zz-no-such-store-e2e", token, { reason: "timing" })).status()).toBe(404);

    expect(await boardOrder(page, "Meera Too Early")).toMatchObject({ fulfilmentStatus: "PLACED" });
  });

  test("the buyer asks from their order page", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    await createVendorSession(page, request, "cancel-request-ui", "/orders");
    const { slug, itemId } = await cashStore(page);
    const token = await placeOrder(request, slug, itemId, "Kiran Asks");
    await accept(page, "Kiran Asks");

    const buyer = await browser.newContext();
    try {
      const buyerPage = await buyer.newPage();
      await buyerPage.goto(`/s/${slug}/o/${token}`);
      await buyerPage.getByRole("button", { name: "Ask the store to cancel" }).click();

      const dialog = buyerPage.getByRole("dialog", { name: "Ask the store to cancel?" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Keep my order" })).toBeFocused();
      const confirm = dialog.getByRole("button", { name: "Send request" });
      await expect(confirm).toBeDisabled();
      await dialog.getByLabel("Time or date doesn't suit me").check();
      await confirm.click();

      await expect(buyerPage.getByText("You asked the store to cancel this order")).toBeVisible();
      await expect(buyerPage.getByRole("button", { name: "Ask the store to cancel" })).toHaveCount(0);
    } finally {
      await buyer.close();
    }
  });

  test("the seller keeps the order; the buyer's page says so", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    await createVendorSession(page, request, "cancel-request-keep", "/orders");
    const { slug, itemId } = await cashStore(page);
    const token = await placeOrder(request, slug, itemId, "Ravi Kept");
    await accept(page, "Ravi Kept");
    expect((await requestCancel(request, slug, token, { reason: "timing" })).status()).toBe(200);

    await page.goto("/orders");
    const card = page.getByRole("article", { name: /Ravi Kept/ });
    // The status line and the request notice both say it.
    await expect(card.getByText("Customer asks to cancel").first()).toBeVisible();
    await card.getByRole("button", { name: "Keep order" }).click();
    await expect(page.getByText("Order kept")).toBeVisible();

    const buyer = await browser.newContext();
    try {
      const buyerPage = await buyer.newPage();
      await buyerPage.goto(`/s/${slug}/o/${token}`);
      await expect(buyerPage.getByText("The store is keeping your order")).toBeVisible();
    } finally {
      await buyer.close();
    }
  });

  test("the seller cancels a requested order with the reason preset", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    await createVendorSession(page, request, "cancel-request-cancel", "/orders");
    const { slug, itemId } = await cashStore(page);
    const token = await placeOrder(request, slug, itemId, "Nisha Cancelled");
    await accept(page, "Nisha Cancelled");
    expect((await requestCancel(request, slug, token, { reason: "timing" })).status()).toBe(200);

    await page.goto("/orders");
    const card = page.getByRole("article", { name: /Nisha Cancelled/ });
    await card.getByRole("button", { name: "Cancel order" }).first().click();

    const dialog = page.getByRole("dialog", { name: /Cancel .*.s order\?/ });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("radio", { name: "Customer asked to cancel" })).toBeChecked();
    await dialog.getByRole("button", { name: "Yes, cancel order" }).click();
    await expect(page.getByText("Order cancelled")).toBeVisible();

    const buyer = await browser.newContext();
    try {
      const buyerPage = await buyer.newPage();
      await buyerPage.goto(`/s/${slug}/o/${token}`);
      await expect(buyerPage.getByRole("heading", { name: "The store cancelled this order" })).toBeVisible();
      await expect(buyerPage.getByText("As you asked")).toBeVisible();
    } finally {
      await buyer.close();
    }
  });
});
