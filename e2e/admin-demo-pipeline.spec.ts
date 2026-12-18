import { expect, test, type Page, type Route } from "@playwright/test";

import { CAN_SET_BILLING, setPlatformRole } from "./helpers/billing-db";
import { CONTEXT_OPTIONS, createVendorSession } from "./helpers/vendor";

/** /admin/demo-stores: the Today queue (lib/demo-pipeline.ts). Needs DEMO_OWNER_EMAIL on the server. */
test.describe("admin demo-store pipeline", () => {
  test.skip(!CAN_SET_BILLING, "needs a local throwaway database to set a platform role");

  const tag = Date.now().toString(36);

  async function build(page: Page, name: string, ref: string) {
    const res = await page.request.post("/api/admin/demo-stores", {
      data: {
        external_ref: `e2e-${tag}-${ref}`,
        profile: { name, area: `Area ${tag}`, display_phone: "+919876543210" },
        items: [{ name: "Cake", price_paise: 50000 }],
      },
    });
    expect(res.status(), await res.text()).toBe(201);
  }

  test("sending from the queue moves the tile, and the queue clears with the keyboard alone", async ({
    page,
    request,
    context,
  }) => {
    // WhatsApp itself stays out of the test.
    await context.route("https://wa.me/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "wa" }));
    const creds = await createVendorSession(page, request, "pipeline-admin");
    await setPlatformRole(creds.email, "ADMIN");
    await build(page, `Keyboard One ${tag}`, "one");
    await build(page, `Keyboard Two ${tag}`, "two");
    await build(page, `Keyboard Three ${tag}`, "three");

    let undoCount = 0;
    page.on("request", (req) => {
      if (req.url().endsWith("/pipeline") && req.postData()?.includes('"undo"')) undoCount += 1;
    });

    await page.goto("/admin/demo-stores");
    const sentTile = page
      .getByRole("group", { name: "Filter by status" })
      .getByRole("button", { name: /^Invite sent/ })
      .locator("[data-count]");
    const before = Number(await sentTile.innerText());
    const left = page.getByText(/actions? left today/);
    const startLeft = Number((await left.innerText()).split(" ")[0]);

    const card = page.getByRole("article");
    await expect(card.getByRole("heading")).toBeFocused();

    // S opens WhatsApp in a new tab and records the send.
    const popup = context.waitForEvent("page");
    await page.keyboard.press("s");
    const tab = await popup;
    // Whichever store is first: other specs' stores may share the queue.
    await tab.waitForURL(/wa\.me\/(\d+)?\?text=/);
    await tab.close();
    await expect(sentTile).toHaveText(String(before + 1));
    await expect(left).toContainText(String(startLeft - 1));

    // U takes it back; the tile and the queue follow.
    await page.keyboard.press("u");
    await expect(sentTile).toHaveText(String(before));
    await expect(left).toContainText(String(startLeft));
    await expect.poll(() => undoCount).toBe(1);
    const undoBefore = undoCount;

    // U straight after an action, before the server has answered: it undoes that
    // action, never the one before it.
    await page.keyboard.press("z");
    await expect(left).toContainText(String(startLeft - 1));
    const secondStore = await card.getByRole("heading").innerText();
    // Only this archive is slow: the undo that follows it goes straight through.
    let slowArchive = true;
    await page.route("**/api/admin/demo-stores/*/pipeline", async (route: Route) => {
      if (slowArchive && route.request().postData()?.includes('"archive"')) {
        await new Promise((resolve) => setTimeout(resolve, 800));
      }
      await route.continue();
    });
    const archived = page.waitForResponse("**/api/admin/demo-stores/*/pipeline");
    await page.keyboard.press("a");
    await expect(left).toContainText(String(startLeft - 2));
    await page.keyboard.press("u");
    await expect(left).toContainText(String(startLeft - 1));
    await expect(card.getByRole("heading")).toHaveText(secondStore);
    await archived;
    slowArchive = false;
    // The server agrees: only the snooze is left, so the second store still leads after a reload.
    await expect.poll(() => undoCount, { timeout: 15_000 }).toBeGreaterThan(undoBefore);
    await page.waitForLoadState("networkidle");
    await page.reload();
    await expect(left).toContainText(String(startLeft - 1));
    await expect(card.getByRole("heading")).toHaveText(secondStore);

    // J and K move without changing anything.
    const firstName = await card.getByRole("heading").innerText();
    await page.keyboard.press("j");
    await expect(card.getByRole("heading")).not.toHaveText(firstName);
    await page.keyboard.press("k");
    await expect(card.getByRole("heading")).toHaveText(firstName);

    // Typing in the message never triggers a shortcut.
    await page.getByLabel("Message").focus();
    await page.keyboard.type("z");
    await expect(left).toContainText(String(startLeft - 1));
    await page.keyboard.press("Escape");

    // Clear everything: snooze with Z, archive with A, turn about. Each new card
    // takes the focus, so nothing but the keyboard is needed.
    const remaining = startLeft - 1; // One was snoozed above.
    for (let i = 0; i < remaining; i++) {
      await expect(left).toContainText(String(remaining - i));
      await expect(card.getByRole("heading")).toBeFocused();
      await page.keyboard.press(i % 2 ? "a" : "z");
    }
    await expect(page.getByText("Pipeline clear")).toBeVisible();
    await expect(page.getByRole("progressbar", { name: "Today's actions done" })).toBeVisible();
  });

  test("Add a video puts a pain-point Reel's page link at the end of the message, and swaps it", async ({
    page,
    request,
  }) => {
    const creds = await createVendorSession(page, request, "pipeline-reels");
    await setPlatformRole(creds.email, "ADMIN");
    await build(page, `Reel Store ${tag}`, "reel");

    await page.goto("/admin/demo-stores");
    const card = page.getByRole("article");
    const message = card.getByLabel("Message");
    const picker = card.getByLabel("Add a video");
    // A kitchen lead (the default type) gets the kitchen Reels listed first.
    await expect(picker.locator("optgroup").first()).toHaveAttribute("label", "Home kitchens");

    await message.fill("Hi, have a look.");
    await picker.selectOption("orders_scattered");
    await expect(message).toHaveValue(/^Hi, have a look\.\n\nA short video of how it works: https?:\/\/[^/]+\/v\/orders_scattered$/);
    await picker.selectOption("jewellery-overselling");
    await expect(message).toHaveValue(/^Hi, have a look\.\n\nA short video of how it works: \S+\/v\/jewellery-overselling$/);
    await picker.selectOption("");
    await expect(message).toHaveValue("Hi, have a look.");
  });

  test("bulk archive: each store on its own, a SALES user only their own", async ({ page, request, browser }) => {
    test.slow();
    const admin = await createVendorSession(page, request, "pipeline-bulk-admin");
    await setPlatformRole(admin.email, "ADMIN");
    await build(page, `Bulk A ${tag}`, "bulk-a");
    await build(page, `Bulk B ${tag}`, "bulk-b");
    const [a, b] = [`e2e-${tag}-bulk-a`, `e2e-${tag}-bulk-b`];
    const bulk = (p: Page, data: unknown) =>
      p.request.post("/api/admin/demo-stores/pipeline/bulk", { data, headers: { "Content-Type": "application/json" } });

    // A repeated ref counts once; an unknown one fails alone and the rest still go through.
    const res = await bulk(page, { refs: [a, b, a, `e2e-${tag}-no-such-store`], action: "archive" });
    expect(res.status(), await res.text()).toBe(200);
    const { data } = (await res.json()) as {
      data: { succeeded: { ref: string; event_id: string }[]; failed: { ref: string; error: string }[] };
    };
    expect(data.succeeded.map((s) => s.ref)).toEqual([a, b]);
    expect(data.failed).toEqual([{ ref: `e2e-${tag}-no-such-store`, error: "not_found" }]);

    // Each archive is a real, undoable pipeline event.
    const undo = await page.request.post(`/api/admin/demo-stores/${b}/pipeline`, {
      data: { action: "undo", event_id: data.succeeded[1]!.event_id },
      headers: { "Content-Type": "application/json" },
    });
    expect(undo.status(), await undo.text()).toBe(200);
    // Archive it again: a store left in the Today queue would shift the keyboard test's count.
    const rearchive = await bulk(page, { refs: [b], action: "archive" });
    expect(((await rearchive.json()) as { data: typeof data }).data.succeeded).toHaveLength(1);

    // Only "archive", nothing else, and 1–100 refs.
    expect((await bulk(page, { refs: [a], action: "delete" })).status()).toBe(400);
    expect((await bulk(page, { refs: [], action: "archive" })).status()).toBe(400);
    expect((await bulk(page, { refs: [a], action: "archive", extra: 1 })).status()).toBe(400);

    const salesCtx = await browser.newContext(CONTEXT_OPTIONS);
    try {
      const salesPage = await salesCtx.newPage();
      const sales = await createVendorSession(salesPage, salesPage.request, "pipeline-bulk-sales");
      await setPlatformRole(sales.email, "SALES");
      await build(salesPage, `Bulk S ${tag}`, "bulk-s");
      const own = `e2e-${tag}-bulk-s`;
      const salesRes = await bulk(salesPage, { refs: [b, own], action: "archive" });
      expect(salesRes.status(), await salesRes.text()).toBe(200);
      const salesData = ((await salesRes.json()) as { data: typeof data }).data;
      expect(salesData.succeeded.map((s) => s.ref)).toEqual([own]);
      // Someone else's store answers like a missing one.
      expect(salesData.failed).toEqual([{ ref: b, error: "not_found" }]);
    } finally {
      await salesCtx.close();
    }
  });
});
