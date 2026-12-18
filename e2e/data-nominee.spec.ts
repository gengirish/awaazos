import { strFromU8, unzipSync } from "fflate";
import { expect, test } from "@playwright/test";

import { CONTEXT_OPTIONS, createVendorSession } from "./helpers/vendor";

/**
 * Settings → Account → Nominee (DPDP s. 14, lib/data-nominee.ts): a person saves, changes and
 * removes their own nominees; another login never sees them; Download my data carries them.
 */
test.describe("data nominee", () => {
  test("save from Settings, see it after a reload and in the export, then remove it", async ({ page, request }) => {
    test.slow();
    const creds = await createVendorSession(page, request, "nominee", "/settings");

    const row = page.getByRole("link", { name: /Nominee/ });
    await expect(row).toContainText("Name someone to use your data rights");
    await row.click();
    await expect(page).toHaveURL(/\/settings\/nominee$/);
    await expect(page.getByRole("heading", { level: 1, name: "Nominee" })).toBeVisible();

    // The person's own email is refused before anything is sent.
    const first = page.getByRole("group", { name: "Your nominee" });
    await first.getByLabel("Full name").fill("Ravi Kumar");
    await first.getByLabel("Their email").fill(creds.email);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(first.getByText("A nominee is someone else")).toBeVisible();

    await first.getByLabel("Their email").fill("");
    await first.getByLabel("Their mobile number").fill("98765 43210");
    await page.getByRole("button", { name: "Add another person" }).click();
    const second = page.getByRole("group", { name: "Nominee 2" });
    await second.getByLabel("Full name").fill("Meena Rao");
    await second.getByLabel("Their email").fill("meena.nominee@example.com");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();

    await page.reload();
    await expect(page.getByRole("group", { name: "Nominee 1" }).getByLabel("Their mobile number")).toHaveValue("98765 43210");
    await expect(page.getByRole("group", { name: "Nominee 2" }).getByLabel("Their email")).toHaveValue(
      "meena.nominee@example.com",
    );

    const api = await page.request.get("/api/me/nominees");
    expect(api.status()).toBe(200);
    expect(((await api.json()) as { data: unknown[] }).data).toEqual([
      { name: "Ravi Kumar", email: null, phone: "+919876543210" },
      { name: "Meena Rao", email: "meena.nominee@example.com", phone: null },
    ]);

    const zip = await page.request.get("/api/me/export");
    expect(zip.status()).toBe(200);
    const account = JSON.parse(strFromU8(unzipSync(new Uint8Array(await zip.body()))["account.json"]!)) as {
      nominees: { name: string }[];
    };
    expect(account.nominees.map((n) => n.name)).toEqual(["Ravi Kumar", "Meena Rao"]);

    await page.goto("/settings");
    await expect(page.getByRole("link", { name: /Nominee/ })).toContainText("2 people named");

    // Remove both: the list empties.
    await page.goto("/settings/nominee");
    await page.getByRole("button", { name: "Remove Meena Rao" }).click();
    await page.getByRole("button", { name: "Remove Ravi Kumar" }).click();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
    const after = await page.request.get("/api/me/nominees");
    expect(((await after.json()) as { data: unknown[] }).data).toEqual([]);
  });

  test("the API refuses a bad list and keeps each login's nominees apart", async ({ browser }) => {
    test.slow();
    const ctxA = await browser.newContext(CONTEXT_OPTIONS);
    const ctxB = await browser.newContext(CONTEXT_OPTIONS);
    try {
      const pageA = await ctxA.newPage();
      const pageB = await ctxB.newPage();
      await createVendorSession(pageA, ctxA.request, "noma");
      await createVendorSession(pageB, ctxB.request, "nomb");

      const bad = await pageA.request.put("/api/me/nominees", {
        data: { nominees: [{ name: "", email: "", phone: "12" }] },
      });
      expect(bad.status()).toBe(400);
      const badBody = (await bad.json()) as { issues: { path: (string | number)[] }[] };
      expect(badBody.issues.map((i) => i.path.join("."))).toEqual(
        expect.arrayContaining(["nominees.0.name", "nominees.0.phone"]),
      );
      // The values typed never come back.
      expect(JSON.stringify(badBody)).not.toContain('"12"');

      const tooMany = Array.from({ length: 4 }, (_, i) => ({ name: `N${i}`, email: `n${i}@example.com`, phone: "" }));
      expect((await pageA.request.put("/api/me/nominees", { data: { nominees: tooMany } })).status()).toBe(400);

      const ok = await pageA.request.put("/api/me/nominees", {
        data: { nominees: [{ name: "Only A's", email: "only-a@example.com", phone: "" }] },
      });
      expect(ok.status()).toBe(200);

      const bList = await pageB.request.get("/api/me/nominees");
      expect(((await bList.json()) as { data: unknown[] }).data).toEqual([]);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});
