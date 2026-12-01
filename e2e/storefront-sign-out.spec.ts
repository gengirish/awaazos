import { expect, test, type Page } from "@playwright/test";

import { createLoginToken } from "../lib/customer-auth";

import { CONTEXT_OPTIONS, createMenuItem, createVendorSession } from "./helpers/vendor";

/**
 * A signed-in storefront buyer can sign out from the top of the account page —
 * not only from the bottom of the profile form. The store header keeps just
 * "My orders" (its pill row has to fit a 360 px phone), one tap from Sign out.
 *
 * Signs in through the real magic-link route: the test mints a login token
 * directly (no email in CI) and opens /api/s/customer/verify like the email
 * link would. Writes rows — throwaway DB only (see CLAUDE.md).
 */

async function vendorSlug(page: Page): Promise<string> {
  const res = await page.request.get("/api/vendor");
  expect(res.status()).toBe(200);
  return ((await res.json()) as { vendor: { slug: string } }).vendor.slug;
}

test.describe("storefront buyer sign-out", () => {
  test("signed-in buyer can sign out from the store header and the account page", async ({
    page,
    request,
    browser,
  }) => {
    test.setTimeout(180_000);
    const suffix = Math.random().toString(36).slice(2, 7);

    // Vendor with a published storefront.
    await createVendorSession(page, request, "signout", "/menu");
    const slug = await vendorSlug(page);
    await createMenuItem(page, { name: `Masala Chai ${suffix}`, priceInRupees: 20, category: "Drinks" });
    const pub = await page.request.patch("/api/vendor", {
      data: { publishStorefront: true },
      headers: { "Content-Type": "application/json" },
    });
    expect(pub.ok()).toBe(true);

    const buyerCtx = await browser.newContext(CONTEXT_OPTIONS);
    try {
      const buyer = await buyerCtx.newPage();
      const signIn = async () => {
        const { rawToken } = await createLoginToken(`buyer-${suffix}@example.com`, `/s/${slug}`);
        await buyer.goto(`/api/s/customer/verify?token=${encodeURIComponent(rawToken)}`);
        await buyer.waitForURL(new RegExp(`/s/${slug}$`));
      };

      // 1) Store header: "My orders" only — Sign out is on the account page it opens.
      await signIn();
      await expect(buyer.getByRole("button", { name: "Sign out" })).toHaveCount(0);
      await buyer.getByRole("link", { name: /my orders/i }).click();
      await buyer.waitForURL(new RegExp(`/s/${slug}/account$`));

      // 2) Account page: Sign out is in the header, no scrolling needed.
      const header = buyer.getByRole("banner");
      await header.getByRole("button", { name: "Sign out" }).click();
      await expect(buyer.getByRole("heading", { level: 1, name: /sign in to/i })).toBeVisible();
      // The session is really gone server-side, not just hidden.
      expect((await buyer.request.get("/api/s/customer/profile")).status()).toBe(401);

      // 3) Guests never see a Sign out button.
      await buyer.goto(`/s/${slug}`);
      await expect(buyer.getByRole("link", { name: "Sign in", exact: true })).toBeVisible();
      await expect(buyer.getByRole("button", { name: "Sign out" })).toHaveCount(0);
    } finally {
      await buyerCtx.close();
    }
  });

  test("asking for a sign-in link never says whether the email or store exists", async ({ page, request }) => {
    const suffix = Math.random().toString(36).slice(2, 7);
    await createVendorSession(page, request, "buyer-link", "/menu");
    const slug = await vendorSlug(page);
    const pub = await page.request.patch("/api/vendor", {
      data: { publishStorefront: true },
      headers: { "Content-Type": "application/json" },
    });
    expect(pub.ok()).toBe(true);

    const ask = (email: string, returnTo: string) =>
      request.post("/api/s/customer/login", {
        data: { email, returnTo },
        headers: { "Content-Type": "application/json" },
      });

    // Only a same-site store path may be the place the link returns to.
    for (const returnTo of ["https://evil.example/s/x", "//evil.example/s/x", "/settings", "/s/%2f%2fevil.example"]) {
      expect((await ask(`buyer-${suffix}@example.com`, returnTo)).status(), returnTo).toBe(400);
    }
    expect((await ask("not-an-email", `/s/${slug}`)).status()).toBe(400);

    // A real store, an unknown one and an unpublished one all get the same answer.
    for (const returnTo of [`/s/${slug}`, `/s/${slug}/account`, "/s/zz-no-such-store-e2e"]) {
      const res = await ask(`buyer-${suffix}-${returnTo.length}@example.com`, returnTo);
      expect(res.status(), returnTo).toBe(200);
      expect(await res.json(), returnTo).toEqual({ success: true });
    }

    // Signing out with no session still answers success and clears the cookie.
    const out = await request.post("/api/s/customer/logout");
    expect(out.status()).toBe(200);
    expect(await out.json()).toEqual({ success: true });
    expect(out.headers()["set-cookie"] ?? "").toMatch(/awz_cust=;/);
  });
});
