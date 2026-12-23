import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

/**
 * Instant demo store (/try, lib/try-store.ts). The generator itself is covered by
 * lib/__tests__/try-store.db.test.ts with a fake model; CI has no model key and no
 * Turnstile, so here we only pin what a deployment without TRY_STORE_ENABLED does:
 * the route isn't there, and nothing is created.
 */
test.describe("instant demo store, switched off", () => {
  test("POST /api/try-store answers 404 while TRY_STORE_ENABLED is off", async ({ request }) => {
    test.skip(process.env.TRY_STORE_ENABLED === "1", "the route is on in this environment");
    const res = await request.post("/api/try-store", {
      data: { category: "kitchen", prompt: "I make eggless cakes and brownies in Kondapur", turnstileToken: "x" },
      headers: { "Content-Type": "application/json" },
    });
    expect(res.status()).toBe(404);
  });

  test("/try is a 404 and a store miss offers no /try link", async ({ page }) => {
    test.skip(process.env.TRY_STORE_ENABLED === "1", "the page is on in this environment");
    const tryPage = await page.goto("/try");
    expect(tryPage?.status()).toBe(404);

    const miss = await page.goto("/s/zz-no-such-store-e2e");
    expect(miss?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "This store isn't available" })).toBeVisible();
    await expect(page.getByRole("link", { name: /make your own store/i })).toHaveCount(0);
  });

  test("editing, keeping and sharing are not there either", async ({ page, request }) => {
    test.skip(process.env.TRY_STORE_ENABLED === "1", "the routes are on in this environment");
    expect((await page.goto("/try/keep/zz-no-such-store-e2e"))?.status()).toBe(404);
    expect((await page.goto("/try/edit/zz-no-such-store-e2e"))?.status()).toBe(404);
    const edit = await request.post("/api/try-store/edit", {
      data: { slug: "zz-no-such-store-e2e", name: "x", prices: [] },
      headers: { "Content-Type": "application/json" },
    });
    expect(edit.status()).toBe(404);
    const share = await request.get("/try/share/zz-no-such-store-e2e", { maxRedirects: 0 });
    expect(share.status()).toBe(404);
    const keep = await request.post("/api/try-store/keep", {
      data: { mode: "signed_in", slug: "zz-no-such-store-e2e" },
      headers: { "Content-Type": "application/json" },
    });
    expect(keep.status()).toBe(404);
  });
});

/**
 * /offer (app/offer/page.tsx): the one-offer landing page. Same flag as /try. When on, its
 * only links are the skip link and "Make my demo store" → /try, and its text passes contrast.
 */
test.describe("offer page", () => {
  test("/offer is a 404 while TRY_STORE_ENABLED is off", async ({ page }) => {
    test.skip(process.env.TRY_STORE_ENABLED === "1", "the page is on in this environment");
    expect((await page.goto("/offer"))?.status()).toBe(404);
  });

  test("/offer has one call to action, to /try, and passes contrast", async ({ page }) => {
    test.skip(process.env.TRY_STORE_ENABLED !== "1", "needs TRY_STORE_ENABLED=1");
    expect((await page.goto("/offer"))?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: "See your online store in about a minute." })).toBeVisible();

    const hrefs = await page.locator("a[href]").evaluateAll((links) => links.map((a) => a.getAttribute("href")));
    expect(hrefs).toEqual(["#main", "/try", "/try"]);
    await expect(page.getByRole("link", { name: "Make my demo store" })).toHaveCount(2);

    const { violations } = await new AxeBuilder({ page }).withRules(["color-contrast"]).exclude("[aria-hidden='true']").analyze();
    expect(violations.flatMap((v) => v.nodes.map((n) => n.target.join(" ")))).toEqual([]);

    await page.getByRole("link", { name: "Make my demo store" }).first().click();
    await expect(page).toHaveURL(/\/try$/);
  });
});
