import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import {
  CAN_SET_BILLING,
  daysFromNow,
  markDemoClaimedByRef,
  setDemoPipelineByRef,
  setPlatformRole,
} from "./helpers/billing-db";
import { createVendorSession } from "./helpers/vendor";

/**
 * /admin/demo-stores' status filter (`?status=`). Each test signs in a fresh SALES
 * user, who sees only the stores they built, so the counts are exact whatever
 * other specs leave in the database.
 */
test.describe("admin demo-store status filter", () => {
  test.skip(!CAN_SET_BILLING, "needs a local throwaway database to set a platform role");

  type Stores = { built: string; sent: string; expired: string; claimed: string; archivedSent: string };

  /** One store per tile, plus an archived one that had been sent. */
  async function seed(page: Page, request: APIRequestContext, label: string): Promise<Stores> {
    const creds = await createVendorSession(page, request, `status-${label}`);
    await setPlatformRole(creds.email, "SALES");
    const tag = `${label}-${Date.now().toString(36)}`;
    const names: Stores = {
      built: `Filter Built ${tag}`,
      sent: `Filter Sent ${tag}`,
      expired: `Filter Expired ${tag}`,
      claimed: `Filter Claimed ${tag}`,
      archivedSent: `Filter Archived ${tag}`,
    };
    const ref = (key: keyof Stores) => `e2e-${tag}-${key.toLowerCase()}`;
    // A number each, or the stores would flag each other as duplicates.
    for (const [i, key] of (Object.keys(names) as (keyof Stores)[]).entries()) {
      const res = await page.request.post("/api/admin/demo-stores", {
        data: {
          external_ref: ref(key),
          profile: { name: names[key], area: `Area ${tag}`, display_phone: `+91987654321${i}` },
          items: [{ name: "Cake", price_paise: 50000 }],
        },
      });
      expect(res.status(), await res.text()).toBe(201);
    }
    const act = async (key: keyof Stores, data: object) => {
      const res = await page.request.post(`/api/admin/demo-stores/${ref(key)}/pipeline`, {
        data,
        headers: { "Content-Type": "application/json" },
      });
      expect(res.status(), await res.text()).toBe(200);
    };
    // Snoozed, so it stays "built" without joining an admin's Today queue in other specs.
    await act("built", { action: "snooze", days: 3 });
    await act("sent", { action: "sent", opened: false });
    await act("archivedSent", { action: "sent", opened: false });
    await act("archivedSent", { action: "archive" });
    // The whole follow-up sequence, done: second nudge six days ago.
    await setDemoPipelineByRef(ref("expired"), { inviteSentAt: daysFromNow(-20), lastNudgeAt: daysFromNow(-6), nudgeCount: 2 });
    // Claimed, and nudged just now, so it isn't "going quiet" in anyone's queue.
    await markDemoClaimedByRef(ref("claimed"));
    await setDemoPipelineByRef(ref("claimed"), { lastNudgeAt: new Date(), nudgeCount: 1 });
    return names;
  }

  const tiles = (page: Page) => page.getByRole("group", { name: "Filter by status" });
  const tile = (page: Page, label: string) => tiles(page).getByRole("button", { name: new RegExp(`^${label}`) });
  const listed = (page: Page) => page.locator("#demo-stores").getByRole("heading", { level: 3 });
  const summary = (page: Page) => page.locator("#demo-stores [data-filter-summary]");

  async function expectTotals(page: Page) {
    for (const label of ["Built, not sent", "Invite sent", "Invite expired", "Claimed"]) {
      await expect(tile(page, label).locator("[data-count]")).toHaveText("1");
    }
  }

  test("each tile filters the list on the server; the tiles keep their totals", async ({ page, request }) => {
    const stores = await seed(page, request, "each");
    await page.goto("/admin/demo-stores?view=all");
    await expect(listed(page)).toHaveText([stores.claimed, stores.expired, stores.sent, stores.built]);

    const cases = [
      { label: "Built, not sent", status: "built", name: stores.built },
      { label: "Invite sent", status: "sent", name: stores.sent },
      { label: "Invite expired", status: "expired", name: stores.expired },
      { label: "Claimed", status: "claimed", name: stores.claimed },
    ];
    for (const c of cases) {
      // Filtered by the server: the request for the page carries the param.
      const navigated = page.waitForURL((url) => url.searchParams.get("status") === c.status);
      await tile(page, c.label).click();
      await navigated;
      await expect(tile(page, c.label)).toHaveAttribute("aria-pressed", "true");
      await expect(tiles(page).locator('[aria-pressed="true"]')).toHaveCount(1);
      await expect(listed(page)).toHaveText([c.name]);
      await expect(summary(page)).toContainText(`Showing 1 · ${c.label} · Clear filter`);
      await expect(page).toHaveURL(/view=all/);
      await expectTotals(page);
    }

    // The HTML itself holds only the matching store: nothing is hidden in the browser.
    const html = await (await page.request.get("/admin/demo-stores?status=sent&view=all")).text();
    expect(html).toContain(stores.sent);
    expect(html).not.toContain(stores.built);
    expect(html).not.toContain(stores.expired);
  });

  test("a status and Archived combine: archived stores that had reached that status", async ({ page, request }) => {
    const stores = await seed(page, request, "arch");
    await page.goto("/admin/demo-stores?view=all&show=archived");
    await expect(listed(page)).toHaveText([stores.archivedSent]);

    await tile(page, "Invite sent").click();
    await expect(page).toHaveURL(/status=sent/);
    await expect(page).toHaveURL(/show=archived/);
    await expect(page.getByRole("radio", { name: "Archived" })).toBeChecked();
    await expect(listed(page)).toHaveText([stores.archivedSent]);
    await expect(summary(page)).toContainText("Showing 1 · Invite sent");

    // Active + Invite sent: the live one only.
    await page.getByText("Active", { exact: true }).click();
    await expect(page).not.toHaveURL(/show=archived/);
    await expect(listed(page)).toHaveText([stores.sent]);

    // Archived + Built, not sent: none of this user's.
    await page.goto("/admin/demo-stores?status=built&view=all&show=archived");
    await expect(listed(page)).toHaveCount(0);
    await expect(page.getByText("No stores in this status.")).toBeVisible();
    await expect(summary(page)).toContainText("Showing 0 · Built, not sent");
    await expectTotals(page);
  });

  test("the filter survives a reload, Back undoes it, and unknown values are ignored", async ({ page, request }) => {
    const stores = await seed(page, request, "url");
    await page.goto("/admin/demo-stores?view=all");
    await tile(page, "Invite expired").click();
    await expect(page).toHaveURL(/status=expired/);
    await expect(listed(page)).toHaveText([stores.expired]);

    await page.reload();
    await expect(tile(page, "Invite expired")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("tab", { name: "All" })).toHaveAttribute("aria-selected", "true");
    await expect(listed(page)).toHaveText([stores.expired]);

    await page.goBack();
    await expect(page).not.toHaveURL(/status=/);
    await expect(listed(page)).toHaveCount(4);
    await expect(tiles(page).locator('[aria-pressed="true"]')).toHaveCount(0);

    for (const bad of ["archived", "SENT", "nope"]) {
      await page.goto(`/admin/demo-stores?view=all&status=${bad}`);
      await expect(listed(page)).toHaveCount(4);
      await expect(tiles(page).locator('[aria-pressed="true"]')).toHaveCount(0);
      await expect(summary(page)).toHaveCount(0);
    }
    await page.goto("/admin/demo-stores?view=all&status=sent&status=built");
    await expect(listed(page)).toHaveCount(4);

    // Today view filters too: the built store is snoozed, so nothing in that status needs doing today.
    await page.goto("/admin/demo-stores?status=built");
    await expect(page.getByText("No stores in this status.")).toBeVisible();
  });

  test("Clear filter and a second tap both clear it; Select all takes the filtered stores", async ({ page, request }) => {
    const stores = await seed(page, request, "clear");
    await page.goto("/admin/demo-stores?view=all&status=sent");
    await expect(listed(page)).toHaveText([stores.sent]);

    // Select all respects the filter: only the one sent store.
    await page.getByRole("button", { name: "Select all Invite sent (1)" }).click();
    await expect(page.getByRole("button", { name: "Archive (1)" })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: `Select ${stores.sent}` })).toBeChecked();
    await page.getByRole("button", { name: "Clear", exact: true }).click();

    await page.getByRole("link", { name: "Clear filter" }).click();
    await expect(page).not.toHaveURL(/status=/);
    await expect(page).toHaveURL(/view=all/);
    await expect(listed(page)).toHaveCount(4);
    await expect(summary(page)).toHaveCount(0);
    // With no filter, Select all is the unsent stores' bulk invite again.
    await expect(page.getByRole("button", { name: "Select all Built, not sent (1)" })).toBeVisible();

    await tile(page, "Claimed").click();
    await expect(listed(page)).toHaveText([stores.claimed]);
    // A claimed store can't be bulk-selected, so there is no Select all.
    await expect(page.getByRole("button", { name: /^Select all/ })).toHaveCount(0);
    await tile(page, "Claimed").click();
    await expect(page).not.toHaveURL(/status=/);
    await expect(tile(page, "Claimed")).toHaveAttribute("aria-pressed", "false");
    await expect(listed(page)).toHaveCount(4);
  });
});
