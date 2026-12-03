import { expect, test, type Page } from "@playwright/test";

import { CAN_SET_BILLING, setStaffRole } from "./helpers/billing-db";
import { CONTEXT_OPTIONS, createVendorSession, openStoreForMenuOrders } from "./helpers/vendor";

/**
 * One pre-order's money, `/drops/[id]/money` (lib/profit.ts rule 6): money in
 * from its paid orders, spent (cost price of what sold plus expenses linked to
 * it) and kept. MANAGER and up; a cashier is sent to the counter, another
 * store's drop is a 404 and a draft goes to its editor.
 */

const JSON_HEADERS = { "Content-Type": "application/json" };

function istYmd(days: number): string {
  return new Date(Date.now() + 5.5 * 60 * 60 * 1000 + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

async function createDrop(page: Page, title: string, menuItemId: string, priceInPaise: number): Promise<string> {
  const res = await page.request.post("/api/drops", {
    data: {
      title,
      date: istYmd(2),
      fulfilmentMode: "PICKUP",
      fulfilmentStart: "17:00",
      fulfilmentEnd: "19:00",
      closesAtDate: istYmd(1),
      closesAtTime: "21:00",
      items: [{ menuItemId, priceInPaise, maxQty: 20 }],
    },
    headers: JSON_HEADERS,
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { data: { id: string } }).data.id;
}

async function openDrop(page: Page, dropId: string) {
  const res = await page.request.patch(`/api/drops/${dropId}/status`, { data: { status: "OPEN" }, headers: JSON_HEADERS });
  expect(res.status(), await res.text()).toBe(200);
}

/** One figure from the Money section: the <dd> after its <dt>. */
function figure(page: Page, label: "Money in" | "Spent" | "Kept") {
  return page
    .getByRole("region", { name: "Money" })
    .locator("dt", { hasText: new RegExp(`^${label}$`) })
    .locator("xpath=following-sibling::dd[1]");
}

/** A store selling one ₹250 item that cost ₹100, with a pre-order taking orders. */
async function seedDrop(page: Page, label: string) {
  const suffix = Math.random().toString(36).slice(2, 7);
  const store = await openStoreForMenuOrders(page);
  const method = await page.request.patch("/api/vendor", { data: { costMethod: "ITEM_COST" }, headers: JSON_HEADERS });
  expect(method.status()).toBe(200);
  const created = await page.request.post("/api/menu", {
    data: { name: `Money Cake ${suffix}`, priceInRupees: 250, costInRupees: 100 },
    headers: JSON_HEADERS,
  });
  expect(created.status()).toBe(201);
  const item = (await created.json()).data as { id: string };
  const title = `Money drop ${label} ${suffix}`;
  const dropId = await createDrop(page, title, item.id, 25000);
  await openDrop(page, dropId);
  return { store, dropId, title };
}

test.describe("pre-order money page", () => {
  test("paid orders, their cost and a linked expense add up to what the pre-order kept", async ({
    page,
    request,
  }) => {
    test.slow();
    await createVendorSession(page, request, "drop-money");
    const { store, dropId, title } = await seedDrop(page, "sums");

    // A buyer orders 2 for pickup, paying on collection.
    const detail = await page.request.get(`/api/drops/${dropId}`);
    const dropItemId = ((await detail.json()) as { data: { items: { id: string }[] } }).data.items[0]!.id;
    const order = await page.request.post(`/api/s/${store.slug}/orders`, {
      data: {
        customerName: "Money Buyer",
        customerPhone: "98480 12345",
        fulfilmentType: "PICKUP",
        paymentMethod: "CASH",
        dropId,
        items: [{ dropItemId, qty: 2 }],
      },
      headers: JSON_HEADERS,
    });
    expect(order.status(), await order.text()).toBe(201);

    // Unpaid, it isn't money in yet.
    await page.goto(`/drops/${dropId}/money`);
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
    await expect(figure(page, "Money in")).toHaveText("₹0.00");

    const board = (await (await page.request.get("/api/storefront-orders")).json()) as { data: { id: string }[] };
    const orderId = board.data[0]!.id;
    const paid = await page.request.patch(`/api/drops/${dropId}/orders/${orderId}`, {
      data: { action: "mark_paid" },
      headers: JSON_HEADERS,
    });
    expect(paid.status(), await paid.text()).toBe(200);

    // 2 × ₹250 in, 2 × ₹100 cost price: ₹300 kept.
    await page.reload();
    await expect(figure(page, "Money in")).toHaveText("₹500.00");
    await expect(figure(page, "Spent")).toHaveText("₹200.00");
    await expect(figure(page, "Kept")).toHaveText(/^₹300\.00/);

    // An expense linked to this pre-order counts; one that isn't, doesn't.
    for (const body of [
      { amountInRupees: 30, category: "packaging", spentOn: istYmd(0), note: "Boxes for this drop", dropId },
      { amountInRupees: 999, category: "packaging", spentOn: istYmd(0), note: "Unrelated" },
    ]) {
      const res = await page.request.post("/api/expenses", { data: body, headers: JSON_HEADERS });
      expect(res.status(), await res.text()).toBe(201);
    }
    await page.reload();
    await expect(figure(page, "Spent")).toHaveText("₹230.00");
    await expect(figure(page, "Kept")).toHaveText(/^₹270\.00/);
    await expect(page.getByText("Boxes for this drop")).toBeVisible();
    await expect(page.getByText("Unrelated")).toHaveCount(0);
  });

  test("a draft goes to its editor, and another store's pre-order is not found", async ({ page, request, browser }) => {
    await createVendorSession(page, request, "drop-money-owner");
    const { dropId, title } = await seedDrop(page, "owner");
    const created = await page.request.post("/api/menu", {
      data: { name: `Draft item ${Date.now()}`, priceInRupees: 100 },
      headers: JSON_HEADERS,
    });
    const draftItem = (await created.json()).data as { id: string };
    const draftId = await createDrop(page, `Draft money ${Date.now()}`, draftItem.id, 10000);

    await page.goto(`/drops/${draftId}/money`);
    await expect(page).toHaveURL(new RegExp(`/drops/${draftId}/edit$`));

    const otherCtx = await browser.newContext(CONTEXT_OPTIONS);
    const other = await otherCtx.newPage();
    await createVendorSession(other, other.request, "drop-money-other");
    // A real 404, not a streamed "not found" under a 200: no loading.tsx sits
    // above this page (lib/__tests__/vendor-not-found-status.test.ts).
    for (const path of [
      `/drops/${dropId}/money`,
      "/drops/not-a-real-drop/money",
      `/drops/${dropId}/edit`,
      `/drops/${dropId}/prep`,
    ]) {
      const res = await other.goto(path);
      expect(res?.status(), path).toBe(404);
      await expect(other.getByText("This page could not be found."), path).toBeVisible();
      await expect(other.getByRole("region", { name: "Money" }), path).toHaveCount(0);
    }
    await expect(other.getByText(title)).toHaveCount(0);
    await otherCtx.close();
  });

  test.describe("by staff role", () => {
    test.skip(!CAN_SET_BILLING, "needs a local throwaway database to change a staff role");

    test("a cashier is sent to the counter; a manager sees the money", async ({ page, request }) => {
      const creds = await createVendorSession(page, request, "drop-money-roles");
      const { dropId, title } = await seedDrop(page, "roles");

      await setStaffRole(creds.email, "CASHIER");
      await page.goto(`/drops/${dropId}/money`);
      await expect(page).toHaveURL(/\/pos(\?|$)/);

      await setStaffRole(creds.email, "MANAGER");
      await page.goto(`/drops/${dropId}/money`);
      await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
    });
  });
});
