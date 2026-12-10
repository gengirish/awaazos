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

/** An IST calendar day `days` from today, YYYY-MM-DD (as e2e/drop-money.spec.ts). */
function istYmd(days: number): string {
  return new Date(Date.now() + 5.5 * 60 * 60 * 1000 + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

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

  test("the Menu, Pre-orders and Settings tabs show the store without cost, UPI ID or other values, and each visit is logged", async ({
    page,
    request,
    browser,
  }) => {
    test.slow();
    await storeWithOrder(page, request);
    const created = await page.request.post("/api/menu", {
      data: { name: "Support Barfi", priceInRupees: 220, costInRupees: 73.21, category: "Sweets", tagsCsv: "festive" },
      headers: JSON_HEADERS,
    });
    expect(created.status(), await created.text()).toBe(201);
    const barfi = ((await created.json()) as { data: { id: string } }).data;
    expect((await page.request.post(`/api/menu/${barfi.id}/stock`, { data: { set: 10 } })).status()).toBe(200);
    const drop = await page.request.post("/api/drops", {
      data: {
        title: "Support Weekend Box",
        date: istYmd(2),
        fulfilmentMode: "PICKUP",
        fulfilmentStart: "17:00",
        fulfilmentEnd: "19:00",
        closesAtDate: istYmd(1),
        closesAtTime: "21:00",
        items: [{ menuItemId: barfi.id, priceInPaise: 25000, maxQty: 20 }],
      },
      headers: JSON_HEADERS,
    });
    expect(drop.status(), await drop.text()).toBe(201);
    const upi = await page.request.patch("/api/vendor", { data: { upiId: "secretshop@okaxis" }, headers: JSON_HEADERS });
    expect(upi.status(), await upi.text()).toBe(200);
    const { vendor } = (await (await page.request.get("/api/vendor")).json()) as { vendor: { id: string } };
    expect((await page.request.post("/api/vendor/support-access", { data: { hours: 24 }, headers: JSON_HEADERS })).status()).toBe(201);

    const admin = await supportAdmin(browser, "support-view-tabs");
    try {
      await admin.goto(`/admin/vendors/${vendor.id}/support?tab=menu`);
      await expect(admin.getByRole("heading", { level: 2, name: "Menu" })).toBeVisible();
      const menu = admin.getByRole("table");
      await expect(menu.getByText("Support Barfi")).toBeVisible();
      await expect(menu.getByText("10 in stock")).toBeVisible();
      await expect(menu.getByText("Tags: festive")).toBeVisible();
      await expect(admin.getByText("No offers.")).toBeVisible();
      expect(await admin.content(), "cost price").not.toContain("73.21");

      const tabs = admin.getByRole("navigation", { name: "Support view sections" });
      await tabs.getByRole("link", { name: "Pre-orders" }).click();
      await expect(admin.getByRole("heading", { level: 2, name: "Pre-orders" })).toBeVisible();
      await expect(admin.getByRole("heading", { level: 3, name: "Support Weekend Box" })).toBeVisible();
      await expect(admin.getByText("0 sold of 20")).toBeVisible();
      await expect(admin.getByText("Draft · not open yet")).toBeVisible();

      await tabs.getByRole("link", { name: "Settings" }).click();
      await expect(admin.getByRole("heading", { level: 2, name: "Settings" })).toBeVisible();
      await expect(tabs.getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
      const upiRow = admin.locator("dt", { hasText: /^UPI ID saved$/ }).locator("xpath=following-sibling::dd[1]");
      await expect(upiRow).toHaveText("Yes");
      const published = admin.locator("dt", { hasText: /^Store published$/ }).locator("xpath=following-sibling::dd[1]");
      await expect(published).toHaveText("Yes");
      expect(await admin.content(), "UPI ID").not.toContain("secretshop");

      expect((await supportViews(page)).slice(0, 3)).toEqual(["settings", "drops", "menu"]);
    } finally {
      await admin.context().close();
    }
  });

  test("with access off, support can ask the owner by email; it never turns access on", async ({
    page,
    request,
    browser,
  }) => {
    test.slow();
    const store = await storeWithOrder(page, request);
    const askPath = `/api/admin/vendors/${store.id}/support-access-request`;
    const admin = await supportAdmin(browser, "support-view-ask");
    try {
      await admin.goto(`/admin/vendors?q=${store.slug}`);
      await admin.getByRole("button", { name: "Ask the owner for access" }).click();
      await admin.getByRole("dialog").getByRole("button", { name: "Send the email" }).click();
      // Sent when this deployment has email set up; CI has none, so "didn't go".
      await expect(admin.getByText(/^Asked\. The owner has an email|The email didn't go/)).toBeVisible();

      // Asking granted nothing and logged nothing.
      const state = (await (await page.request.get("/api/vendor/support-access")).json()) as SupportState;
      expect(state.data.grant).toBeNull();
      expect(state.data.views).toEqual([]);
      await admin.goto(`/admin/vendors/${store.id}/support`);
      await expect(admin.getByRole("heading", { name: "Support access is off for this store" })).toBeVisible();
      await expect(admin.getByRole("button", { name: "Ask the owner for access" })).toBeVisible();

      // Once the owner turns it on there is nothing to ask.
      expect((await page.request.post("/api/vendor/support-access", { data: { hours: 24 }, headers: JSON_HEADERS })).status()).toBe(201);
      const again = await admin.request.post(askPath);
      expect(again.status()).toBe(409);
      expect(((await again.json()) as { error: string }).error).toBe("already_on");
      await admin.goto(`/admin/vendors?q=${store.slug}`);
      await expect(admin.getByRole("link", { name: "Support view" })).toBeVisible();
      await expect(admin.getByRole("button", { name: "Ask the owner for access" })).toHaveCount(0);

      expect((await admin.request.post("/api/admin/vendors/not-a-real-store/support-access-request")).status()).toBe(404);
    } finally {
      await admin.context().close();
    }

    // The owner, ADMIN and SALES can't ask.
    expect((await page.request.post(askPath)).status()).toBe(404);
    for (const role of ["ADMIN", "SALES"] as const) {
      const other = await supportAdmin(browser, `support-view-ask-${role.toLowerCase()}`, role);
      try {
        expect((await other.request.post(askPath)).status(), role).toBe(404);
      } finally {
        await other.context().close();
      }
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
