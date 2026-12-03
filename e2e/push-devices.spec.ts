import { createHash } from "node:crypto";

import { expect, test } from "@playwright/test";

import { CAN_SET_BILLING, addPushDevice } from "./helpers/billing-db";
import { CONTEXT_OPTIONS, createVendorSession } from "./helpers/vendor";

/**
 * Phone alert devices (lib/push-devices.ts, Settings → Notifications): each
 * staff member sees and removes only their own devices for the active store.
 * The endpoint is a credential, so it never comes back: the list carries its
 * SHA-256. Another store's device is a 404 by id, and a delete by endpoint
 * never says whether the endpoint existed.
 *
 * e2e runs have no VAPID keys, so registering a device answers 503 and the
 * device rows are written straight to the local database (addPushDevice).
 */

const JSON_HEADERS = { "Content-Type": "application/json" };

type DeviceList = {
  data: { id: string; label: string | null; createdAt: string; lastSuccessAt: string | null; endpointHash: string }[];
  meta: { configured: boolean; vendorDeviceCount: number };
};

const VALID_DEVICE = {
  endpoint: "https://fcm.googleapis.com/fcm/send/e2e-not-a-real-subscription",
  keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) },
  label: "E2E browser",
};

test.describe("phone alert devices", () => {
  test("a new store has no devices, and the settings page says so", async ({ page, request }) => {
    await createVendorSession(page, request, "push-empty");

    const list = await page.request.get("/api/push/subscriptions");
    expect(list.status()).toBe(200);
    const body = (await list.json()) as DeviceList;
    expect(body.data).toEqual([]);
    expect(body.meta.vendorDeviceCount).toBe(0);

    if (body.meta.configured) {
      // Only a browser push service may be saved: our server POSTs to it on every order.
      const elsewhere = await page.request.post("/api/push/subscriptions", {
        data: { ...VALID_DEVICE, endpoint: "https://attacker.example/collect" },
        headers: JSON_HEADERS,
      });
      expect(elsewhere.status()).toBe(400);
    } else {
      const register = await page.request.post("/api/push/subscriptions", { data: VALID_DEVICE, headers: JSON_HEADERS });
      expect(register.status()).toBe(503);
      expect(await register.json()).toEqual({ error: "push_not_configured" });
      expect((await page.request.post("/api/push/test")).status()).toBe(503);
    }

    expect((await page.request.delete("/api/push/subscriptions/not-a-real-device")).status()).toBe(404);
    expect((await page.request.delete("/api/push/subscriptions")).status()).toBe(400);

    await page.goto("/settings/notifications");
    await expect(page.getByRole("heading", { level: 1, name: "Notifications" })).toBeVisible();
    await expect(page.getByText(/No devices yet/)).toBeVisible();
    if (!body.meta.configured) {
      await expect(page.getByText("Phone alerts aren't set up on this server yet.")).toBeVisible();
    }
  });

  test.describe("with saved devices", () => {
    test.skip(!CAN_SET_BILLING, "needs a local throwaway database to save a device row");

    test("the owner sees and removes their device; another store can't see or remove it", async ({
      page,
      request,
      browser,
    }) => {
      const owner = await createVendorSession(page, request, "push-owner");
      const device = await addPushDevice(owner.email, "E2E Pixel");

      const list = await page.request.get("/api/push/subscriptions");
      const text = await list.text();
      const body = JSON.parse(text) as DeviceList;
      expect(body.data).toHaveLength(1);
      expect(body.data[0]).toMatchObject({
        id: device.id,
        label: "E2E Pixel",
        lastSuccessAt: null,
        endpointHash: createHash("sha256").update(device.endpoint).digest("hex"),
      });
      expect(body.meta.vendorDeviceCount).toBe(1);
      // Write-only: neither the endpoint nor its keys ever come back.
      expect(text).not.toContain(device.endpoint);
      expect(text).not.toContain("p256dh");

      const otherCtx = await browser.newContext(CONTEXT_OPTIONS);
      const other = await otherCtx.newPage();
      await createVendorSession(other, other.request, "push-other");
      expect(((await (await other.request.get("/api/push/subscriptions")).json()) as DeviceList).data).toEqual([]);
      expect((await other.request.delete(`/api/push/subscriptions/${device.id}`)).status()).toBe(404);
      // By endpoint: the same answer whether or not it existed, and nothing removed.
      const byEndpoint = await other.request.delete(`/api/push/subscriptions?endpoint=${encodeURIComponent(device.endpoint)}`);
      expect(byEndpoint.status()).toBe(200);
      expect(await byEndpoint.json()).toEqual({ success: true });
      await otherCtx.close();
      expect(((await (await page.request.get("/api/push/subscriptions")).json()) as DeviceList).data).toHaveLength(1);

      await page.goto("/settings/notifications");
      await expect(page.getByText("E2E Pixel")).toBeVisible();
      await expect(page.getByText(/No alerts yet/)).toBeVisible();
      await page.getByRole("button", { name: "Remove E2E Pixel" }).click();
      await page.getByRole("group", { name: "Remove E2E Pixel?" }).getByRole("button", { name: "Yes, remove" }).click();
      await expect(page.getByText(/No devices yet/)).toBeVisible();

      expect(((await (await page.request.get("/api/push/subscriptions")).json()) as DeviceList).data).toEqual([]);
      expect((await page.request.delete(`/api/push/subscriptions/${device.id}`)).status()).toBe(404);
    });
  });
});
