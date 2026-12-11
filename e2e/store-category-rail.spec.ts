import { expect, test } from "@playwright/test";

import { CONTEXT_OPTIONS, createMenuItem, createVendorSession, openStoreForMenuOrders } from "./helpers/vendor";

/**
 * The store page's left category rail (components/storefront/StoreCategoryRail.tsx):
 * two or more categories (listed A–Z) get a rail fixed on the left beside the items; a tap
 * scrolls to the category and marks it current, the rail stays put while the
 * page scrolls, and a search hides the entries of emptied categories.
 *
 * Writes real rows — run against a throwaway Postgres only (see CLAUDE.md).
 */
test.describe("store category rail", () => {
  test("jumps to a category, stays fixed, follows the search", async ({ page, request, browser }) => {
    test.slow(); // seeds 12 menu items over the API
    const suffix = Math.random().toString(36).slice(2, 7);
    await createVendorSession(page, request, "rail", "/menu");
    const menu: Record<string, string[]> = {
      Snacks: ["Samosa", "Kachori", "Vada Pav", "Dabeli"],
      Drinks: ["Masala Chai", "Filter Coffee", "Lassi", "Rose Milk"],
      Sweets: ["Ragi Laddu", "Gulab Jamun", "Rasmalai", "Kaju Katli"],
    };
    for (const [category, names] of Object.entries(menu)) {
      for (const name of names) await createMenuItem(page, { name: `${name} ${suffix}`, priceInRupees: 30, category });
    }
    const { slug } = await openStoreForMenuOrders(page);

    const ctx = await browser.newContext(CONTEXT_OPTIONS);
    try {
      const buyer = await ctx.newPage();
      await buyer.goto(`/s/${slug}`);
      const rail = buyer.getByRole("navigation", { name: "Categories" });
      await expect(rail).toBeVisible();
      await expect(rail.getByRole("link")).toHaveText([/Drinks$/, /Snacks$/, /Sweets$/]);
      // The rail sits left of the items.
      const railBox = await rail.boundingBox();
      const headingBox = await buyer.getByRole("heading", { name: "Drinks", exact: true }).boundingBox();
      expect(railBox && headingBox && railBox.x + railBox.width <= headingBox.x).toBe(true);

      const sweets = rail.getByRole("link", { name: "Sweets" });
      await sweets.click();
      await expect(sweets).toHaveAttribute("aria-current", "location");
      await expect(buyer.getByRole("heading", { name: "Sweets", exact: true })).toBeInViewport();
      // Fixed while the page scrolled: still on screen, just under the top bar.
      await expect(rail).toBeInViewport();
      const after = await rail.boundingBox();
      expect(after && after.y).toBeLessThan(80);

      // Scrolling back up moves the highlight with the page.
      await buyer.evaluate(() => window.scrollTo(0, 0));
      await expect(rail.getByRole("link", { name: "Drinks" })).toHaveAttribute("aria-current", "location");
      await expect(sweets).not.toHaveAttribute("aria-current", "location");

      // A search hides the categories it emptied.
      await buyer.getByRole("button", { name: "Search items" }).click();
      await buyer.getByLabel("Search items").fill("lassi");
      await expect(rail.getByRole("link")).toHaveText([/Drinks$/]);
      await buyer.getByRole("button", { name: "Close search" }).click();
      await expect(rail.getByRole("link")).toHaveCount(3);
    } finally {
      await ctx.close();
    }
  });
});
