import { expect, test, type Page } from "@playwright/test";

import { createLoginToken } from "../lib/customer-auth";

import { CONTEXT_OPTIONS, createMenuItem, createVendorSession, openStoreForMenuOrders } from "./helpers/vendor";

/**
 * DPDP for buyers (TODO 6.4): checkout says who gets the buyer's details and
 * links to the buyers' part of the Privacy Policy, and a signed-in buyer can
 * delete their account. Deleting it removes the sign-in only: the order stays
 * on the seller's board with the buyer's name (decided 2026-12-15).
 *
 * Signs the buyer in through the real magic-link route with a minted token (no
 * email in CI). Writes rows — throwaway DB only (see CLAUDE.md).
 */

async function vendorName(page: Page): Promise<string> {
  const res = await page.request.get("/api/vendor");
  expect(res.status()).toBe(200);
  return ((await res.json()) as { vendor: { name: string } }).vendor.name;
}

test.describe("buyer privacy", () => {
  test("checkout names the store and links to the buyers' privacy notice", async ({ page, request, browser }) => {
    test.slow();
    const suffix = Math.random().toString(36).slice(2, 7);
    const item = `Poha ${suffix}`;
    await createVendorSession(page, request, "buyernotice", "/menu");
    await createMenuItem(page, { name: item, priceInRupees: 40, category: "Snacks" });
    const { slug } = await openStoreForMenuOrders(page);
    const store = await vendorName(page);

    const buyerCtx = await browser.newContext(CONTEXT_OPTIONS);
    try {
      const buyer = await buyerCtx.newPage();
      await buyer.goto(`/s/${slug}`);
      await buyer.getByRole("button", { name: `Add ${item}` }).click();
      await buyer.getByRole("button", { name: "Checkout" }).click();
      const sheet = buyer.getByRole("dialog", { name: "Checkout" });

      await expect(sheet.getByText(`${store} gets your name`, { exact: false })).toBeVisible();
      const link = sheet.getByRole("link", { name: /how your details are used/i });
      await expect(link).toHaveAttribute("href", "/legal/privacy#buyers");
      // A new tab, so the half-filled checkout survives reading it.
      await expect(link).toHaveAttribute("target", "_blank");

      await buyer.goto("/legal/privacy#buyers");
      await expect(buyer.locator("h2#buyers")).toHaveText("If you order from a store");
    } finally {
      await buyerCtx.close();
    }
  });

  test("a buyer deletes their account; the order stays with the seller", async ({ page, request, browser }) => {
    test.setTimeout(240_000);
    const suffix = Math.random().toString(36).slice(2, 7);
    const item = `Upma ${suffix}`;
    const buyerName = `Delete Buyer ${suffix}`;
    const email = `delete-${suffix}@example.com`;
    await createVendorSession(page, request, "buyerdelete", "/menu");
    await createMenuItem(page, { name: item, priceInRupees: 60, category: "Snacks" });
    const { slug } = await openStoreForMenuOrders(page);

    const buyerCtx = await browser.newContext(CONTEXT_OPTIONS);
    try {
      const buyer = await buyerCtx.newPage();
      const signIn = async () => {
        const { rawToken } = await createLoginToken(email, `/s/${slug}`);
        await buyer.goto(`/api/s/customer/verify?token=${encodeURIComponent(rawToken)}`);
        await buyer.waitForURL(new RegExp(`/s/${slug}$`));
      };

      // ── Signed-in buyer places an order ─────────────────────────────
      await signIn();
      await buyer.getByRole("button", { name: `Add ${item}` }).click();
      await buyer.getByRole("button", { name: "Checkout" }).click();
      const sheet = buyer.getByRole("dialog", { name: "Checkout" });
      await sheet.getByLabel("Your name").fill(buyerName);
      await sheet.getByLabel("Mobile number").fill("98480 11223");
      await sheet.getByRole("button", { name: /place order(?: & pay)? · ₹60\.00/i }).click();
      await buyer.waitForURL(new RegExp(`/s/${slug}/o/[^/]+$`), { timeout: 120_000 });

      await buyer.goto(`/s/${slug}/account`);
      await expect(buyer.getByRole("heading", { name: /my orders at/i })).toBeVisible();
      await expect(buyer.getByRole("link", { name: new RegExp(item) })).toBeVisible();
      await expect(buyer.getByRole("link", { name: /how your details are used/i })).toHaveAttribute(
        "href",
        "/legal/privacy#buyers",
      );

      // ── Delete: Cancel first does nothing, then confirm ──────────────
      await buyer.getByRole("button", { name: "Delete my account" }).click();
      const confirm = buyer.getByRole("dialog", { name: "Delete your account?" });
      await expect(confirm).toContainText("Orders you have already placed stay with the store");
      await confirm.getByRole("button", { name: "Cancel" }).click();
      expect((await buyer.request.get("/api/s/customer/profile")).status()).toBe(200);

      await buyer.getByRole("button", { name: "Delete my account" }).click();
      await buyer.getByRole("dialog", { name: "Delete your account?" }).getByRole("button", { name: "Delete account" }).click();
      await buyer.waitForURL(new RegExp(`/s/${slug}/account\\?deleted=1$`));
      await expect(buyer.getByRole("status").filter({ hasText: "Your account is deleted" })).toBeVisible();
      await expect(buyer.getByRole("heading", { level: 1, name: /sign in to/i })).toBeVisible();
      expect((await buyer.request.get("/api/s/customer/profile")).status()).toBe(401);
      // Deleting again with no session is a plain 401.
      expect((await buyer.request.delete("/api/s/customer/profile")).status()).toBe(401);

      // ── The same email signs in to a fresh, empty account ─────────────
      await signIn();
      await buyer.goto(`/s/${slug}/account`);
      await expect(buyer.getByText("No orders yet.", { exact: false })).toBeVisible();

      // ── The seller still has the order, with the buyer's name ─────────
      await page.goto("/orders");
      await expect(page.getByRole("article", { name: new RegExp(buyerName) })).toBeVisible();
    } finally {
      await buyerCtx.close();
    }
  });
});
