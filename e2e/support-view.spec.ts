import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";

import { CAN_SET_BILLING, setPlatformRole } from "./helpers/billing-db";
import { CONTEXT_OPTIONS, createMenuItem, createVendorSession } from "./helpers/vendor";

/**
 * The read-only support view, /admin/vendors/[id]/support (lib/support-view.ts,
 * docs/SUPPORT_VIEW_PLAN.md step 2): a SUPER_ADMIN sees one store's orders only
 * while its owner has support access on, never the buyer's name, full phone or
 * address, and every visit shows up in the owner's Settings → Help from support.
 */

const JSON_HEADERS = { "Content-Type": "application/json" };
const BUYER = { name: "Zeta Hidden Buyer", phone: "+919848011223", address: "77 Secret Lane" };

type SupportState = { data: { grant: unknown; views: { view: string; at: string }[] } };

/** A store taking delivery menu orders, with one order from a buyer whose details must stay hidden. */
async function storeWithOrder(page: Page, request: APIRequestContext) {
  await createVendorSession(page, request, "support-view-owner");
  const item = await createMenuItem(page, { name: "Support Laddu", priceInRupees: 150, category: "Sweets" });
  const settings = await page.request.patch("/api/vendor", {
    data: { publishStorefront: true, acceptPayOnDelivery: true, menuFulfilmentMode: "BOTH" },
    headers: JSON_HEADERS,
  });
  expect(settings.status(), await settings.text()).toBe(200);
  expect((await page.request.patch("/api/vendor", { data: { acceptMenuOrders: true } })).status()).toBe(200);
  const { vendor } = (await (await page.request.get("/api/vendor")).json()) as { vendor: { id: string; slug: string } };

  const order = await request.post(`/api/s/${vendor.slug}/menu-orders`, {
    data: {
      items: [{ menuItemId: item.id, qty: 2 }],
      customerName: BUYER.name,
      customerPhone: BUYER.phone,
      fulfilmentType: "DELIVERY",
      deliveryAddress: BUYER.address,
      deliveryLocality: "Yelahanka",
      paymentMethod: "CASH",
    },
    headers: JSON_HEADERS,
  });
  expect(order.status(), await order.text()).toBe(201);
  return vendor;
}

async function supportAdmin(browser: Browser, label: string, role: "SUPER_ADMIN" | "ADMIN" | "SALES" = "SUPER_ADMIN") {
  const ctx = await browser.newContext(CONTEXT_OPTIONS);
  const page = await ctx.newPage();
  const creds = await createVendorSession(page, page.request, label);
  await setPlatformRole(creds.email, role);
  return page;
}

async function supportViews(owner: Page): Promise<string[]> {
  const res = await owner.request.get("/api/vendor/support-access");
  return ((await res.json()) as SupportState).data.views.map((v) => v.view);
}

test.describe("support view", () => {
  test.skip(!CAN_SET_BILLING, "needs a local throwaway database to give the support user a platform role");

  test("with access on, support sees the orders and one bill, never the buyer's details, and the owner sees the visits", async ({
    page,
    request,
    browser,
  }) => {
    test.slow();
    const store = await storeWithOrder(page, request);
    expect((await page.request.post("/api/vendor/support-access", { data: { hours: 24 }, headers: JSON_HEADERS })).status()).toBe(201);

    const admin = await supportAdmin(browser, "support-view-admin");
    try {
      await admin.goto(`/admin/vendors?q=${store.slug}`);
      await admin.getByRole("link", { name: "Support view" }).click();
      await admin.waitForURL(new RegExp(`/admin/vendors/${store.id}/support$`));
      await expect(admin.getByRole("heading", { level: 2, name: "Orders" })).toBeVisible();
      await expect(admin.getByRole("status").filter({ hasText: "support access on until" })).toBeVisible();

      const table = admin.getByRole("table");
      await expect(table.getByText("Menu order")).toBeVisible();
      await expect(table.getByText("…1223")).toBeVisible();
      // Rule 1: not in the HTML at all, not merely hidden.
      const html = await admin.content();
      for (const secret of [BUYER.name, "9848011223", "98480 11223", BUYER.address, "Yelahanka"]) {
        expect(html, secret).not.toContain(secret);
      }

      // One bill: its lines and what happened, still without the buyer.
      const billLink = table.getByRole("link", { name: /^AWZ-\d{8}-\d{4}$/ });
      const bill = (await billLink.innerText()).trim();
      await billLink.click();
      await expect(admin.getByRole("heading", { level: 2, name: bill })).toBeVisible();
      await expect(admin.getByRole("cell", { name: "Support Laddu" })).toBeVisible();
      await expect(admin.getByText("Delivery", { exact: true })).toBeVisible();
      await expect(admin.getByRole("listitem").filter({ hasText: /Placed$/ })).toBeVisible();
      const billHtml = await admin.content();
      for (const secret of [BUYER.name, "9848011223", BUYER.address]) {
        expect(billHtml, secret).not.toContain(secret);
      }

      // A bill number this store doesn't have.
      await admin.goto(`/admin/vendors/${store.id}/support?bill=AWZ-19990101-0001`);
      await expect(admin.getByText("No bill with that number in this store")).toBeVisible();

      // The owner sees each visit, newest first.
      expect((await supportViews(page)).slice(0, 3)).toEqual(["order", "order", "orders"]);
    } finally {
      await admin.context().close();
    }
  });

  test("with access off, before or after the owner turns it off, nothing is shown and nothing is logged", async ({
    page,
    request,
    browser,
  }) => {
    test.slow();
    const store = await storeWithOrder(page, request);
    const admin = await supportAdmin(browser, "support-view-off");
    try {
      const expectOff = async () => {
        const res = await admin.goto(`/admin/vendors/${store.id}/support`);
        expect(res?.status()).toBe(200);
        await expect(admin.getByRole("heading", { name: "Support access is off for this store" })).toBeVisible();
        await expect(admin.getByRole("table")).toHaveCount(0);
        await expect(admin.getByText(/AWZ-\d{8}-\d{4}/)).toHaveCount(0);
      };

      await expectOff();
      await admin.goto(`/admin/vendors?q=${store.slug}`);
      await expect(admin.getByText(`/s/${store.slug}`, { exact: true })).toBeVisible();
      await expect(admin.getByRole("link", { name: "Support view" })).toHaveCount(0);

      // On, then off again: back to nothing.
      expect((await page.request.post("/api/vendor/support-access", { data: { hours: 24 }, headers: JSON_HEADERS })).status()).toBe(201);
      expect((await page.request.delete("/api/vendor/support-access")).status()).toBe(200);
      await expectOff();
      await admin.goto(`/admin/vendors/${store.id}/support?bill=AWZ-19990101-0001`);
      await expect(admin.getByRole("heading", { name: "Support access is off for this store" })).toBeVisible();

      expect(await supportViews(page)).toEqual([]);
    } finally {
      await admin.context().close();
    }
  });

  test("only a SUPER_ADMIN reaches it: ADMIN, SALES and store owners get 404, as does an unknown store", async ({
    page,
    request,
    browser,
  }) => {
    test.slow();
    const store = await storeWithOrder(page, request);
    expect((await page.request.post("/api/vendor/support-access", { data: { hours: 24 }, headers: JSON_HEADERS })).status()).toBe(201);
    const path = `/admin/vendors/${store.id}/support`;

    // The store's own owner: a platform role, not store ownership, is what this page needs.
    expect((await page.goto(path))?.status()).toBe(404);
    for (const role of ["ADMIN", "SALES"] as const) {
      const other = await supportAdmin(browser, `support-view-${role.toLowerCase()}`, role);
      try {
        expect((await other.goto(path))?.status(), role).toBe(404);
      } finally {
        await other.context().close();
      }
    }
    const superAdmin = await supportAdmin(browser, "support-view-unknown");
    try {
      expect((await superAdmin.goto("/admin/vendors/not-a-real-store/support"))?.status()).toBe(404);
    } finally {
      await superAdmin.context().close();
    }
    expect(await supportViews(page)).toEqual([]);
  });
});
