import { expect, test } from "@playwright/test";

import { CAN_SET_BILLING, seedItemPhotos } from "./helpers/billing-db";
import { createMenuItem, createVendorSession, openStoreForMenuOrders } from "./helpers/vendor";

/**
 * Which product an order is for (lib/order-line-product.ts): a goods store can
 * list many products under one name, so each item line on the orders board shows
 * the product's photo and opens it big, with its other photos and category.
 *
 * e2e runs have no Vercel Blob, so the photos are seeded in the local database
 * (files under /public).
 *
 * Writes real rows — run against a throwaway Postgres only (see CLAUDE.md).
 */

const JSON_HEADERS = { "Content-Type": "application/json" };

test.describe("order item photo", () => {
  test.skip(!CAN_SET_BILLING, "seeds photos in the local database");

  test("two products share a name; the seller opens the line and sees the one that was ordered", async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const suffix = Math.random().toString(36).slice(2, 7);
    const name = `Chain bracelet ${suffix}`;

    await createVendorSession(page, request, "itemphoto", "/orders");
    await createMenuItem(page, { name, priceInRupees: 300, category: "Bracelets" });
    const ordered = await createMenuItem(page, { name, priceInRupees: 300, category: "Anti tarnish" });
    await seedItemPhotos(ordered.id, ["/food/bread.webp", "/food/barfi.webp"]);
    const { slug } = await openStoreForMenuOrders(page);

    const res = await request.post(`/api/s/${slug}/menu-orders`, {
      data: {
        items: [{ menuItemId: ordered.id, qty: 1 }],
        customerName: "Meera Photo",
        customerPhone: "+919848054321",
        fulfilmentType: "PICKUP",
        paymentMethod: "CASH",
      },
      headers: JSON_HEADERS,
    });
    expect(res.status(), await res.text()).toBe(201);

    // The board's API carries the product with the line.
    const list = (await (await page.request.get("/api/storefront-orders")).json()) as {
      data: { customerName: string | null; items: { product?: { photoUrl: string | null; photos: string[]; category: string | null } | null }[] }[];
    };
    const order = list.data.find((o) => o.customerName === "Meera Photo");
    expect(order?.items[0]?.product).toMatchObject({
      photoUrl: "/food/bread.webp",
      photos: ["/food/bread.webp", "/food/barfi.webp"],
      category: "Anti tarnish",
    });

    await page.goto("/orders");
    const card = page.getByRole("article", { name: /Meera Photo/ });
    await card.getByRole("button", { name: new RegExp(`1 × ${name}.*see photo`) }).click();

    const sheet = page.getByRole("dialog", { name });
    await expect(sheet).toBeVisible();
    const photo = sheet.getByTestId("order-item-photo");
    await expect(photo).toHaveAttribute("src", /bread\.webp/);
    await expect(sheet.getByText("Anti tarnish")).toBeVisible();

    // The other photo of the same product, one tap away.
    await sheet.getByRole("button", { name: "Show photo 2 of 2" }).click();
    await expect(photo).toHaveAttribute("src", /barfi\.webp/);

    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(sheet).toBeHidden();
  });
});
