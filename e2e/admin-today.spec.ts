import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import type { UserRole } from "@prisma/client";

import { CAN_SET_BILLING, backdateVendor, setPlatformRole } from "./helpers/billing-db";
import { createVendorSession, type VendorCreds } from "./helpers/vendor";

/**
 * /admin "Today" (app/admin/page.tsx), the sidebar and the Ctrl+K search: what each platform role sees,
 * that the numbers match /admin/metrics, the period picker, the phone menu, keyboard use, the
 * "Nudge all" dialog and an axe pass. The database holds other specs' rows, so nothing asserts a global count.
 */

const GREETING = /^(Good morning|Good afternoon|Good evening)/;

async function adminSession(
  page: Page,
  request: Parameters<typeof createVendorSession>[1],
  role: UserRole,
  label: string,
): Promise<VendorCreds> {
  const creds = await createVendorSession(page, request, label);
  await setPlatformRole(creds.email, role);
  return creds;
}

/** Every section streams in on its own: wait until no skeleton is left. */
async function settled(page: Page) {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
}

async function openToday(page: Page, path = "/admin") {
  const res = await page.goto(path);
  expect(res?.status(), path).toBe(200);
  await settled(page);
}

/** The big number in the card or cell that carries `label` (the markup differs on /admin and /admin/metrics). */
function bigNumber(page: Page, label: string) {
  return page
    .getByText(label, { exact: true })
    .first()
    .locator("xpath=ancestor::*[.//p[contains(@class,'tabular-nums')]][1]")
    .locator("p.tabular-nums")
    .first();
}

test.describe("admin Today", () => {
  test.skip(!CAN_SET_BILLING, "needs a local throwaway database to set a platform role");

  test("a store owner with no platform role gets 404 on /admin", async ({ page, request }) => {
    await createVendorSession(page, request, "today-user");
    const res = await page.goto("/admin");
    expect(res?.status()).toBe(404);
  });

  test("SUPER_ADMIN sees every section", async ({ page, request }) => {
    test.slow();
    await adminSession(page, request, "SUPER_ADMIN", "today-super");
    await openToday(page);

    await expect(page.getByRole("heading", { level: 1 })).toHaveText(GREETING);
    const needs = page.getByRole("region", { name: "Needs you today" });
    await expect(needs.getByRole("article")).toHaveCount(4);
    await expect(needs.getByRole("heading", { name: "Free access ending" })).toBeVisible();

    const kpis = page.getByRole("region", { name: "Key numbers" });
    await expect(kpis.getByText("Sales (GMV)", { exact: true })).toBeVisible();
    await expect(kpis.getByText("Today so far", { exact: true })).toBeVisible();

    for (const name of ["Where buyers drop off", "Seller heartbeat", "Unpaid orders"]) {
      await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
    }
    await expect(page.getByRole("combobox", { name: "Search stores and orders" })).toBeVisible();
    await expect(page.getByRole("link", { name: "New demo store" })).toHaveAttribute("href", "/admin/demo-stores/new");
  });

  test("ADMIN sees three cards, no free-access card, no search and no Nudge", async ({ page, request }) => {
    test.slow();
    await adminSession(page, request, "ADMIN", "today-admin");
    await openToday(page);

    await expect(page.getByRole("heading", { level: 1 })).toHaveText(GREETING);
    const needs = page.getByRole("region", { name: "Needs you today" });
    await expect(needs.getByRole("article")).toHaveCount(3);
    await expect(page.getByRole("heading", { name: "Free access ending" })).toHaveCount(0);
    await expect(page.getByRole("combobox")).toHaveCount(0);
    await expect(page.getByRole("link", { name: /^Nudge/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Nudge/ })).toHaveCount(0);
  });

  test("SALES sees only their own demo stores and earnings", async ({ page, request }) => {
    test.slow();
    await adminSession(page, request, "SALES", "today-sales");
    await openToday(page);

    await expect(page.getByRole("heading", { level: 1 })).toHaveText(GREETING);
    await expect(page.getByRole("heading", { level: 2, name: "Your demo stores" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Your earnings" })).toBeVisible();
    for (const name of ["Needs you today", "Seller heartbeat", "Unpaid orders"]) {
      await expect(page.getByRole("heading", { name })).toHaveCount(0);
    }
    await expect(page.getByRole("navigation", { name: "Period" })).toHaveCount(0);
  });

  test("the key numbers match /admin/metrics", async ({ page, request }) => {
    test.slow();
    await adminSession(page, request, "SUPER_ADMIN", "today-numbers");

    await openToday(page);
    const today: Record<string, string> = {};
    const labels = ["Sales (GMV)", "Active sellers", "Voice share", "Today so far"];
    for (const label of labels) today[label] = (await bigNumber(page, label).innerText()).trim();

    await openToday(page, "/admin/metrics");
    for (const label of labels) {
      const onMetrics = (await bigNumber(page, label).innerText()).trim();
      expect(onMetrics, label).not.toBe("");
      expect(today[label], label).toBe(onMetrics);
    }
  });

  test("the period picker switches to 30 days and falls back to 7 for junk", async ({ page, request }) => {
    test.slow();
    await adminSession(page, request, "SUPER_ADMIN", "today-period");
    await openToday(page);

    const picker = page.getByRole("navigation", { name: "Period" });
    await expect(picker.getByRole("link", { name: "Last 7 days" })).toHaveAttribute("aria-current", "page");
    // A tap that lands before the page has hydrated can be lost on a phone: retry it.
    await expect(async () => {
      await picker.getByRole("link", { name: "Last 30 days" }).click();
      await expect(page).toHaveURL(/\/admin\?period=30d$/, { timeout: 5_000 });
    }).toPass({ timeout: 40_000 });
    await expect(picker.getByRole("link", { name: "Last 30 days" })).toHaveAttribute("aria-current", "page");
    await expect(picker.getByRole("link", { name: "Last 7 days" })).not.toHaveAttribute("aria-current", "page");

    await openToday(page, "/admin?period=bogus");
    await expect(picker.getByRole("link", { name: "Last 7 days" })).toHaveAttribute("aria-current", "page");
    await expect(picker.getByRole("link", { name: "Last 30 days" })).not.toHaveAttribute("aria-current", "page");
  });

  test.describe("sidebar", () => {
    test("at 390 px the sections hide behind a Menu button", async ({ page, request }) => {
      test.slow();
      await adminSession(page, request, "SUPER_ADMIN", "today-phone-nav");
      await page.setViewportSize({ width: 390, height: 844 });
      await openToday(page);

      const nav = page.getByRole("navigation", { name: "Admin sections" });
      const menu = page.getByRole("button", { name: "Menu" });
      await expect(nav).toBeHidden();
      await expect(menu).toHaveAttribute("aria-expanded", "false");

      await menu.click();
      await expect(menu).toHaveAttribute("aria-expanded", "true");
      await expect(nav).toBeVisible();
      const links = nav.getByRole("link");
      const n = await links.count();
      expect(n).toBeGreaterThan(3);
      for (let i = 0; i < n; i++) {
        const box = await links.nth(i).boundingBox();
        expect(box?.height ?? 0, `link ${i} height`).toBeGreaterThanOrEqual(44);
      }

      await nav.getByRole("link", { name: "Weekly metrics" }).click();
      await expect(page).toHaveURL(/\/admin\/metrics$/);
      await expect(page.getByRole("navigation", { name: "Admin sections" })).toBeHidden();
      await expect(page.getByRole("button", { name: "Menu" })).toHaveAttribute("aria-expanded", "false");
    });

    test("at 1280 px the sections are always shown", async ({ page, request }, info) => {
      test.skip(info.project.name !== "chromium", "the desktop layout");
      test.slow();
      await adminSession(page, request, "SUPER_ADMIN", "today-desk-nav");
      await page.setViewportSize({ width: 1280, height: 900 });
      await openToday(page);

      const nav = page.getByRole("navigation", { name: "Admin sections" });
      await expect(nav).toBeVisible();
      await expect(page.getByRole("button", { name: "Menu" })).toBeHidden();
      await expect(nav.getByRole("link", { name: "Today", exact: true })).toHaveAttribute("aria-current", "page");
      await expect(nav.getByRole("link", { name: "Weekly metrics" })).not.toHaveAttribute("aria-current", "page");
    });
  });

  test("search finds a store with Ctrl+K and opens it, and the API refuses the wrong role", async ({ page, request }) => {
    test.slow();
    const creds = await adminSession(page, request, "SUPER_ADMIN", "today-search");
    const me = await page.request.get("/api/vendor");
    const { slug } = ((await me.json()) as { vendor: { slug: string } }).vendor;
    await openToday(page);

    const box = page.getByRole("combobox", { name: "Search stores and orders" });
    await page.keyboard.press("Control+K");
    await expect(box).toBeFocused();

    const part = creds.stallName.slice(-14);
    await box.fill(part);
    const option = page.getByRole("option", { name: new RegExp(slug) });
    await expect(option.first()).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(box).toHaveAttribute("aria-activedescendant", /.+/);
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/admin\/vendors\?q=/);
    expect(new URL(page.url()).searchParams.get("q")).toBe(slug);

    expect((await page.request.get("/api/admin/search?q=a")).status()).toBe(400);
    for (const role of ["ADMIN", "SALES"] as const) {
      await setPlatformRole(creds.email, role);
      expect((await page.request.get("/api/admin/search?q=seed")).status(), role).toBe(404);
    }
  });

  test("keyboard only: skip link, tab order, heartbeat tabs and visible focus", async ({ page, request }, info) => {
    test.skip(info.project.name !== "chromium", "needs a hardware keyboard layout");
    test.slow();
    await adminSession(page, request, "SUPER_ADMIN", "today-keys");
    await page.setViewportSize({ width: 1280, height: 900 });
    await openToday(page);

    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to main content" });
    await expect(skip).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main$/);

    // Fresh load: walk the Tab order until the three landmarks of the header and the first card action are met.
    await openToday(page);
    const targets = [
      /^(Last 7 days)$/,
      /^New demo store$/,
      /→/, // the first card action ("Remind sellers →", "Nudge on WhatsApp →" ...)
    ];
    let found = 0;
    const offenders: string[] = [];
    for (let i = 0; i < 80 && found < targets.length; i++) {
      await page.keyboard.press("Tab");
      const info2 = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return null;
        const cs = getComputedStyle(el);
        const text = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ");
        return {
          text,
          visible: (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== "none",
        };
      });
      if (!info2) continue;
      if (!info2.visible && i < 25) offenders.push(`Tab ${i + 1}: "${info2.text.slice(0, 60)}"`);
      if (targets[found].test(info2.text)) found++;
    }
    expect(found, "tab order reached the period picker, New demo store and the first card action in that order").toBe(
      targets.length,
    );
    expect(offenders, `elements focused with no visible indicator:\n${offenders.join("\n")}`).toEqual([]);

    const tablist = page.getByRole("tablist", { name: "Filter stores" });
    const tabs = tablist.getByRole("tab");
    const count = await tabs.count();
    expect(count).toBe(4);
    await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
    await tabs.first().focus();
    await page.keyboard.press("ArrowRight");
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(tabs.first()).toHaveAttribute("aria-selected", "false");
    await page.keyboard.press("End");
    await expect(tabs.nth(count - 1)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Home");
    await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
  });

  test("Nudge all opens a dialog, links stay in WhatsApp's own tab and Escape closes it", async ({ page, request, context }) => {
    test.slow();
    const creds = await adminSession(page, request, "SUPER_ADMIN", "today-nudge");
    // 30 days old with no paid bill: the store shows as "never paid" at risk.
    await backdateVendor(creds.email, 30);
    for (const pattern of ["https://wa.me/**", "https://api.whatsapp.com/**"]) {
      await context.route(pattern, (route) => route.fulfill({ status: 200, contentType: "text/html", body: "stub" }));
    }
    await openToday(page);

    const nudgeAll = page.getByRole("button", { name: /^Nudge all/ });
    await expect(nudgeAll).toBeVisible();

    const opened: Page[] = [];
    context.on("page", (p) => opened.push(p));
    await nudgeAll.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    expect(opened).toHaveLength(0);

    const links = dialog.getByRole("link", { name: /^Open WhatsApp/ });
    await expect(links.first()).toBeFocused();

    const [popup] = await Promise.all([context.waitForEvent("page"), links.first().click()]);
    await popup.close();
    expect(opened).toHaveLength(1);

    await page.bringToFront();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(nudgeAll).toBeFocused();
  });

  for (const [label, width, height] of [
    ["1280 px", 1280, 900],
    ["390 px", 390, 844],
  ] as const) {
    test(`axe: /admin and /admin/metrics have no violations at ${label}`, async ({ page, request }, info) => {
      test.skip(width > 500 && info.project.name !== "chromium", "the desktop width is checked on chromium");
      test.slow();
      await adminSession(page, request, "SUPER_ADMIN", `today-axe-${width}`);
      await page.setViewportSize({ width, height });

      for (const path of ["/admin", "/admin/metrics"]) {
        await openToday(page, path);
        const { violations } = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
          .exclude("[aria-hidden='true']")
          .analyze();
        const report = violations.map(
          (v) =>
            `${v.id} (${v.impact}): ${v.help}\n` +
            v.nodes
              .slice(0, 3)
              .map((n) => `    ${n.target.join(" ")}`)
              .join("\n"),
        );
        expect(report, `${path} at ${label}:\n${report.join("\n")}`).toEqual([]);
      }
    });
  }
});
