import { expect, test } from "@playwright/test";

import { addSupportView, CAN_SET_BILLING, setStaffRole } from "./helpers/billing-db";
import { createVendorSession } from "./helpers/vendor";

/**
 * Settings → Help from support (lib/support-access.ts, docs/SUPPORT_VIEW_PLAN.md
 * step 1): the store's OWNER turns read-only support access on and off, and
 * sees when support looked.
 */

const JSON_HEADERS = { "Content-Type": "application/json" };
const API = "/api/vendor/support-access";
const HOUR_MS = 60 * 60 * 1000;

type SupportState = { data: { grant: { startsAt: string; endsAt: string } | null; views: { view: string; at: string }[] } };

test.describe("support access", () => {
  test("an owner turns it on for 24 hours, sees it in Settings, and turns it off", async ({ page, request }) => {
    test.slow();
    await createVendorSession(page, request, "support-owner");

    await page.goto("/settings");
    const row = page.getByRole("link", { name: /Help from support/ });
    await expect(row).toContainText("Off");
    await row.click();

    await expect(page.getByRole("heading", { level: 1, name: "Help from support" })).toBeVisible();
    const status = page.getByRole("status").filter({ hasText: /support can/ });
    await expect(status).toHaveText("Off: support can't see your store.");
    await expect(page.getByText("Support hasn't looked at your store.")).toBeVisible();

    await page.getByRole("button", { name: "Turn on for 24 hours" }).click();
    await expect(status).toContainText("On: support can see your store until");

    const on = (await (await page.request.get(API)).json()) as SupportState;
    expect(on.data.grant).not.toBeNull();
    const left = new Date(on.data.grant!.endsAt).getTime() - Date.now();
    expect(left).toBeGreaterThan(23 * HOUR_MS);
    expect(left).toBeLessThanOrEqual(24 * HOUR_MS);

    await page.goto("/settings");
    await expect(page.getByRole("link", { name: /Help from support/ })).toContainText("On until");

    await page.goto("/settings/support");
    await page.getByRole("button", { name: "Turn off now" }).click();
    await expect(status).toHaveText("Off: support can't see your store.");
    const off = (await (await page.request.get(API)).json()) as SupportState;
    expect(off.data.grant).toBeNull();
  });

  test("turning it on again moves the end instead of adding a second grant", async ({ page, request }) => {
    await createVendorSession(page, request, "support-extend");

    const first = await page.request.post(API, { data: { hours: 24 }, headers: JSON_HEADERS });
    expect(first.status()).toBe(201);
    const again = await page.request.post(API, { data: { hours: 168 }, headers: JSON_HEADERS });
    expect(again.status()).toBe(200);
    const { data } = (await (await page.request.get(API)).json()) as SupportState;
    expect(new Date(data.grant!.endsAt).getTime() - Date.now()).toBeGreaterThan(167 * HOUR_MS);

    // Only 24 hours or 7 days.
    for (const hours of [0, 48, 720, "24"]) {
      const bad = await page.request.post(API, { data: { hours }, headers: JSON_HEADERS });
      expect(bad.status(), `hours=${JSON.stringify(hours)}`).toBe(400);
    }

    expect((await page.request.delete(API)).status()).toBe(200);
    // Off already: still fine.
    expect((await page.request.delete(API)).status()).toBe(200);
  });

  test.describe("with database access", () => {
    test.skip(!CAN_SET_BILLING, "needs a local throwaway database");

    test("the owner sees each time support looked", async ({ page, request }) => {
      const creds = await createVendorSession(page, request, "support-log");
      expect((await page.request.post(API, { data: { hours: 24 }, headers: JSON_HEADERS })).status()).toBe(201);
      await addSupportView(creds.email, "orders");
      await addSupportView(creds.email, "menu");

      await page.goto("/settings/support");
      const looked = page.getByRole("region", { name: "When support looked" });
      await expect(looked.getByRole("listitem")).toHaveCount(2);
      await expect(looked).toContainText("Looked at your orders");
      // A kitchen reads "menu" (lib/store-vocabulary.ts).
      await expect(looked).toContainText("Looked at your menu");
    });

    test("staff can't see or change it", async ({ page, request }) => {
      const creds = await createVendorSession(page, request, "support-staff");
      await setStaffRole(creds.email, "MANAGER");

      await page.goto("/settings");
      await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
      await expect(page.getByRole("link", { name: /Help from support/ })).toHaveCount(0);
      await page.goto("/settings/support");
      await expect(page).toHaveURL(/\/settings$/);

      expect((await page.request.get(API)).status()).toBe(403);
      expect((await page.request.post(API, { data: { hours: 24 }, headers: JSON_HEADERS })).status()).toBe(403);
      expect((await page.request.delete(API)).status()).toBe(403);
    });
  });

  // Another store's owner can't read or turn it off: e2e/tenant-isolation.spec.ts.
});
