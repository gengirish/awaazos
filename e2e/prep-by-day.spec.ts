import { expect, test } from "@playwright/test";

import { boardMenuItem } from "./helpers/board";
import { CONTEXT_OPTIONS, createMenuItem, createVendorSession } from "./helpers/vendor";

/**
 * Prep sheet for a day (`/orders/prep?date=`, rules in lib/dispatch-day.ts):
 * a pre-order and a slotted menu order handed over on the same day add up to
 * one row per item, and "Who gets what" lists every customer under it. The
 * same orders download for Excel (`/api/storefront-orders/export`, rules in
 * lib/order-export.ts), with the phone cut to its last 4 digits.
 */
test.describe("Prep sheet for a day", () => {
  test.describe.configure({ timeout: 300_000 });

  test("adds up pre-order and menu orders for one day, per item and per customer", async ({ page, request, browser }) => {
    await createVendorSession(page, request, "prep-day");
    const json = { "Content-Type": "application/json" };

    const settings = await page.request.patch("/api/vendor", {
      data: {
        publishStorefront: true,
        acceptPayOnDelivery: true,
        acceptMenuOrders: true,
        // Every day 17:00–19:00 IST, so a menu order can pick the drop's day.
        menuSlots: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "17:00", end: "19:00" }],
      },
      headers: json,
    });
    expect(settings.status(), await settings.text()).toBe(200);
    const { vendor } = (await (await page.request.get("/api/vendor")).json()) as { vendor: { slug: string } };

    const suffix = Math.random().toString(36).slice(2, 6);
    const bread = await createMenuItem(page, { name: `Day Sourdough ${suffix}`, priceInRupees: 300 });
    const brownie = await createMenuItem(page, { name: `Day Brownie ${suffix}`, priceInRupees: 80 });

    // The handover day: two days out (IST).
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
      new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
    );
    const dropTitle = `Day Bakes ${suffix}`;
    const created = await page.request.post("/api/drops", {
      data: {
        title: dropTitle,
        date: day,
        fulfilmentMode: "PICKUP",
        fulfilmentStart: "17:00",
        fulfilmentEnd: "19:00",
        closesAtDate: day,
        closesAtTime: "12:00",
        showEverydayMenu: true,
        items: [{ menuItemId: bread.id, priceInPaise: 30000 }],
      },
      headers: json,
    });
    expect(created.status(), await created.text()).toBe(201);
    const { data: drop } = (await created.json()) as { data: { id: string } };
    const opened = await page.request.patch(`/api/drops/${drop.id}/status`, { data: { status: "OPEN" }, headers: json });
    expect(opened.status(), await opened.text()).toBe(200);
    const detail = (await (await page.request.get(`/api/drops/${drop.id}`)).json()) as {
      data: { items: { id: string }[] };
    };

    const dropOrder = await request.post(`/api/s/${vendor.slug}/orders`, {
      data: {
        dropId: drop.id,
        items: [{ dropItemId: detail.data.items[0]!.id, qty: 4 }],
        customerName: "Drop Divya",
        customerPhone: "+919848054331",
        fulfilmentType: "PICKUP",
        paymentMethod: "CASH",
      },
      headers: json,
    });
    expect(dropOrder.status(), await dropOrder.text()).toBe(201);
    const menuOrder = await request.post(`/api/s/${vendor.slug}/menu-orders`, {
      data: {
        items: [
          { menuItemId: bread.id, qty: 6 },
          { menuItemId: brownie.id, qty: 2 },
        ],
        customerName: "Menu Meera",
        customerPhone: "+919848054332",
        fulfilmentType: "PICKUP",
        paymentMethod: "CASH",
        // 17:00 IST that day.
        slotStart: `${day}T11:30:00.000Z`,
      },
      headers: json,
    });
    expect(menuOrder.status(), await menuOrder.text()).toBe(201);

    // ── The board links to it ───────────────────────────────────────────
    await page.goto("/orders");
    await expect(await boardMenuItem(page, "More actions", "Prep sheet for a day")).toHaveAttribute(
      "href",
      "/orders/prep",
    );

    // ── The day's sheet: one row per item, both sources together ─────────
    await page.goto(`/orders/prep?date=${day}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Prep sheet");
    await expect(page.getByText(dropTitle).first()).toBeVisible();

    const cook = page.getByRole("region", { name: "1. Cook list" });
    await expect(cook.getByRole("row", { name: new RegExp(bread.name) }).getByRole("cell").nth(1)).toHaveText("10");
    await expect(cook.getByRole("row", { name: new RegExp(brownie.name) }).getByRole("cell").nth(1)).toHaveText("2");
    await expect(cook.getByRole("row", { name: /total items/i }).getByRole("cell")).toHaveText(["12"]);

    const who = page.getByRole("region", { name: "2. Who gets what" });
    const breadBlock = who.locator("div", { has: page.getByRole("heading", { name: `${bread.name} × 10` }) }).last();
    await expect(breadBlock.getByRole("listitem")).toHaveCount(2);
    await expect(breadBlock.getByRole("listitem").filter({ hasText: "Drop Divya" })).toContainText("4 ×");
    await expect(breadBlock.getByRole("listitem").filter({ hasText: "Menu Meera" })).toContainText("6 ×");
    await expect(breadBlock.getByRole("link", { name: "+919848054332" })).toHaveAttribute("href", "tel:+919848054332");
    const brownieBlock = who.locator("div", { has: page.getByRole("heading", { name: `${brownie.name} × 2` }) }).last();
    await expect(brownieBlock.getByRole("listitem")).toHaveCount(1);

    // The menu order's slip says where it came from.
    const slips = page.getByRole("region", { name: "3. Packing list" });
    await expect(slips.getByRole("listitem").filter({ hasText: "Menu Meera" }).first()).toContainText("Menu order · 5–7 pm");

    // ── Download for Excel: the same orders, one row per item ───────────
    await expect(page.getByRole("link", { name: "This day's orders" })).toHaveAttribute(
      "href",
      `/api/storefront-orders/export?from=${day}`,
    );
    const file = await page.request.get(`/api/storefront-orders/export?from=${day}`);
    expect(file.status(), await file.text()).toBe(200);
    expect(file.headers()["content-type"]).toContain("text/csv");
    expect(file.headers()["content-disposition"]).toContain(`${vendor.slug}-orders-${day}.csv`);
    expect(file.headers()["cache-control"]).toContain("no-store");
    const bytes = await file.body();
    // A BOM first, so Excel reads it as UTF-8.
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const rows = bytes.subarray(3).toString("utf8").split("\r\n").filter(Boolean);
    expect(rows[0]).toMatch(/^Dispatch date,Time,Bill no\.,/);
    expect(rows.filter((r) => r.includes("Drop Divya"))).toHaveLength(1);
    expect(rows.filter((r) => r.includes("Menu Meera"))).toHaveLength(2);
    expect(rows.find((r) => r.includes("Drop Divya"))).toContain(dropTitle);
    expect(rows.join("\n")).toContain("XXXXXX4332");
    expect(rows.join("\n")).not.toContain("9848054332");
    const dayBefore = new Date(Date.parse(`${day}T00:00:00Z`) - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const backwards = await page.request.get(`/api/storefront-orders/export?from=${day}&to=${dayBefore}`);
    expect(backwards.status()).toBe(400);

    // ── Another day has neither ──────────────────────────────────────────
    const nextDay = new Date(Date.parse(`${day}T00:00:00Z`) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    // A click that lands while the page is still hydrating can be lost: click until it moves.
    await expect(async () => {
      if (!page.url().endsWith(`date=${nextDay}`)) await page.getByRole("link", { name: /^Next day/ }).click();
      await expect(page).toHaveURL(new RegExp(`/orders/prep\\?date=${nextDay}$`), { timeout: 2_000 });
    }).toPass({ timeout: 15_000 });
    await expect(page.getByText("No orders to hand over on this day")).toBeVisible();

    // ── The pre-order's own sheet links to its day ──────────────────────
    await page.goto(`/drops/${drop.id}/prep`);
    await expect(page.getByRole("link", { name: "All orders that day →" })).toHaveAttribute(
      "href",
      `/orders/prep?date=${day}`,
    );
    await expect(page.getByRole("region", { name: "2. Who gets what" })).toContainText("Drop Divya");

    // ── Another store sees none of it on the same day ───────────────────
    const ctxB = await browser.newContext(CONTEXT_OPTIONS);
    try {
      const pageB = await ctxB.newPage();
      await createVendorSession(pageB, request, "prep-day-b");
      await pageB.goto(`/orders/prep?date=${day}`);
      await expect(pageB.getByText("No orders to hand over on this day")).toBeVisible();
      await expect(pageB.getByText("Menu Meera")).toHaveCount(0);
      const fileB = await pageB.request.get(`/api/storefront-orders/export?from=${day}`);
      expect(fileB.status()).toBe(200);
      const textB = (await fileB.body()).toString("utf8");
      // The header row only.
      expect(textB.split("\r\n").filter(Boolean)).toHaveLength(1);
      expect(textB).not.toContain("Menu Meera");
    } finally {
      await ctxB.close();
    }
  });
});
