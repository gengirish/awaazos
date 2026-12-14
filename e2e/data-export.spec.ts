import { readFileSync } from "node:fs";

import { strFromU8, unzipSync } from "fflate";
import { expect, test } from "@playwright/test";

import { CONTEXT_OPTIONS, createMenuItem, createVendorSession } from "./helpers/vendor";

/**
 * `GET /api/me/export` (DPDP right to access, lib/data-export.ts): the owner's
 * ZIP holds their own store's rows, their buyers' full phone numbers (the
 * written exception), and nothing of another store and no secret column.
 */

const BUYER_PHONE = "+919812345670";
const BUYER_NAME = "Export Probe Buyer";

function unzip(bytes: Buffer | Uint8Array): Record<string, string> {
  return Object.fromEntries(Object.entries(unzipSync(new Uint8Array(bytes))).map(([k, v]) => [k, strFromU8(v)]));
}

test.describe("data export", () => {
  test("the ZIP has the owner's store, the buyer's full phone, and nothing of another store or any secret", async ({
    browser,
  }) => {
    // Two sign-ups with setup, a sale and the export: past the default 60 s on a cold dev server.
    test.slow();
    const ctxA = await browser.newContext(CONTEXT_OPTIONS);
    const ctxB = await browser.newContext(CONTEXT_OPTIONS);
    try {
      const pageA = await ctxA.newPage();
      const pageB = await ctxB.newPage();
      const a = await createVendorSession(pageA, ctxA.request, "expa");
      const b = await createVendorSession(pageB, ctxB.request, "expb");

      const item = await createMenuItem(pageA, { name: "Export Probe Thali", priceInRupees: 120 });
      const sale = await pageA.request.post("/api/transactions", {
        data: {
          items: [{ menuItemId: item.id, name: item.name, priceInPaise: item.priceInPaise, qty: 1 }],
          subtotalPaise: 12000,
          discountPaise: 0,
          taxPaise: 0,
          totalPaise: 12000,
          paymentMethod: "UPI",
          source: "MANUAL",
          customerPhone: BUYER_PHONE,
          customerName: BUYER_NAME,
        },
        headers: { "Content-Type": "application/json" },
      });
      expect(sale.status()).toBe(201);
      await createMenuItem(pageB, { name: "Other Store Paneer", priceInRupees: 90 });

      const res = await pageA.request.get("/api/me/export");
      expect(res.status()).toBe(200);
      expect(res.headers()["content-type"]).toBe("application/zip");
      expect(res.headers()["content-disposition"]).toMatch(/^attachment; filename="awaazdo-data-\d{4}-\d{2}-\d{2}\.zip"$/);

      const files = unzip(await res.body());
      const names = Object.keys(files);
      expect(names[0]).toBe("README.txt");
      expect(names).toContain("account.json");
      const storeDirs = [...new Set(names.filter((n) => n.startsWith("stores/")).map((n) => n.split("/")[1]))];
      expect(storeDirs, "only the owner's own store").toHaveLength(1);
      const dir = `stores/${storeDirs[0]}`;

      expect(JSON.parse(files["account.json"]!).account.email).toBe(a.email);
      expect(files[`${dir}/items.csv`]).toContain("Export Probe Thali");
      const orders = files[`${dir}/orders.csv`]!;
      expect(orders).toContain(BUYER_NAME);
      expect(orders).toContain(BUYER_PHONE.slice(1)); // the full number, behind the formula guard
      expect(orders).toContain("120.00");
      expect(files[`${dir}/order-lines.csv`]).toContain("Export Probe Thali");

      const everything = Object.values(files).join("\n");
      expect(everything).not.toContain("Other Store Paneer");
      expect(everything).not.toContain(b.email);
      expect(everything, "no bcrypt hash").not.toMatch(/\$2[aby]\$\d\d\$/);
      for (const column of ["passwordHash", "orderToken", "riderToken", "publicToken", "razorpayKeySecretEnc", "razorpayWebhookSecretEnc", "p256dh", "paymentProofUrl"]) {
        expect(everything, column).not.toContain(column);
      }
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });

  test("Settings → Download my data saves the ZIP", async ({ page, request }) => {
    await createVendorSession(page, request, "expui");
    await page.goto("/settings");
    const button = page.getByRole("button", { name: /Download my data/ });
    await button.scrollIntoViewIfNeeded();
    const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
    expect(download.suggestedFilename()).toMatch(/^awaazdo-data-\d{4}-\d{2}-\d{2}\.zip$/);
    const path = await download.path();
    const files = unzip(readFileSync(path));
    expect(files["README.txt"]).toContain("account.json");
    expect(Object.keys(files).some((n) => n.endsWith("/orders.csv"))).toBe(true);
  });
});
