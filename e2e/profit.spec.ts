import { expect, test } from "@playwright/test";

import { createVendorSession, type TransactionCreated } from "./helpers/vendor";

/** Profit and loss (docs/PROFIT_AND_LOSS_PLAN.md): what a seller kept from what she sold. */
test.describe("profit", () => {
  test("sale, cost and a running cost add up to what you kept", async ({ page, request }) => {
    await createVendorSession(page, request, "profit");

    // Count cost of goods from each item's cost price, so no stock expense is needed.
    const method = await page.request.patch("/api/vendor", { data: { costMethod: "ITEM_COST" } });
    expect(method.status()).toBe(200);

    const created = await page.request.post("/api/menu", {
      data: { name: "Profit Tee", priceInRupees: 300, costInRupees: 120 },
    });
    expect(created.status()).toBe(201);
    const tee = (await created.json()).data as { id: string; name: string };

    const sale = await page.request.post("/api/transactions", {
      data: {
        items: [{ menuItemId: tee.id, name: tee.name, priceInPaise: 30000, qty: 2 }],
        subtotalPaise: 60000,
        taxPaise: 0,
        totalPaise: 60000,
        paymentMethod: "CASH",
        source: "MANUAL",
      },
    });
    expect(sale.status()).toBe(201);
    expect(((await sale.json()) as TransactionCreated).transaction.totalPaise).toBe(60000);

    await page.goto("/analytics?tab=profit");
    const row = (label: string | RegExp) => page.getByText(label).first().locator("xpath=ancestor::*[self::li or self::div or self::tr][1]");

    // Money in 2 x 300, cost of what you sold 2 x 120, nothing spent yet: kept 360.
    await expect(row("Money in from orders")).toContainText(/600/);
    await expect(row("Cost of what you sold")).toContainText(/240/);
    await expect(row("What you kept")).toContainText(/360/);

    // Note a packaging cost through the dialog.
    await page.getByRole("button", { name: "Add expense" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Amount (₹)")).toBeFocused();
    await dialog.getByLabel("Amount (₹)").fill("50");
    await dialog.getByLabel("Category").click();
    await page.getByRole("option", { name: "Packaging" }).click();
    await dialog.getByLabel("Note (optional)").fill("Boxes");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // The totals are server-rendered: 600 - 240 - 50 = 310.
    await expect(row("Running costs")).toContainText(/50/);
    await expect(row("What you kept")).toContainText(/310/);
    await expect(page.getByText("Boxes")).toBeVisible();

    // An empty amount is refused in plain words.
    await page.getByRole("button", { name: "Add expense" }).click();
    await page.getByRole("dialog").getByLabel("Amount (₹)").fill("");
    await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("dialog").getByText("Enter how much you spent")).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();

    // Delete it again: back to 360.
    await page.getByRole("button", { name: /^Delete Packaging expense/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByText("Boxes")).toHaveCount(0);
    await expect(row("What you kept")).toContainText(/360/);
  });
});
