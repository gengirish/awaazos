import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";

import { CAN_SET_BILLING, seedPartnerCharge, setPlatformRole } from "./helpers/billing-db";
import { CONTEXT_OPTIONS, E2E_PASSWORD, createVendorSession } from "./helpers/vendor";

/**
 * A partner's own page (lib/affiliate.ts rule 10): the admin makes a single-use
 * sign-in link on /admin/affiliates, the partner makes an account (or uses the
 * one they are signed in with) and lands on /partner, which shows only their own
 * numbers. The rules behind it are in lib/__tests__/partner-login.db.test.ts.
 * Writes vendors and partners, so local throwaway databases only.
 */

function unique(label: string) {
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  return { code: `e2e-pp-${label}-${suffix}`.slice(0, 40), name: `E2E Partner ${label} ${suffix}` };
}

async function superAdmin(page: Page, request: APIRequestContext) {
  const admin = await createVendorSession(page, request, "pp-admin");
  await setPlatformRole(admin.email, "SUPER_ADMIN");
}

async function createPartner(page: Page, who: ReturnType<typeof unique>): Promise<string> {
  const res = await page.request.post("/api/admin/affiliates", {
    data: { code: who.code, name: who.name, sharePercent: "20", shareMonths: 12 },
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { data: { id: string } }).data.id;
}

/** A store the partner brought that paid ₹5,900 incl. GST 40 days ago: ₹1,000 payable at 20%. */
async function seedStore(request: APIRequestContext, partnerId: string): Promise<string> {
  const s = unique("store");
  const res = await request.post("/api/auth/register", {
    data: {
      email: `${s.code}@example.com`,
      password: E2E_PASSWORD,
      acceptedTerms: true,
      acceptedPrivacy: true,
      name: "E2E Partner Store Owner",
      stallName: s.name,
      storeHandle: s.code,
      stallType: "HOME_KITCHEN",
      phone: "+919876543210",
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const { vendorId } = (await res.json()) as { vendorId: string };
  await seedPartnerCharge(partnerId, vendorId, 590_000, 40);
  return s.name;
}

async function makeLinkInAdmin(page: Page, partnerName: string): Promise<string> {
  await page.goto("/admin/affiliates");
  const card = page.locator("article").filter({ has: page.getByRole("heading", { name: partnerName }) });
  await card.locator("summary", { hasText: "Partner page login" }).click();
  await card.getByRole("button", { name: "Make a sign-in link" }).click();
  const made = card.getByRole("status").filter({ hasText: "/partner-invite/" });
  await expect(made).toBeVisible();
  const url = (await made.locator(".font-mono").textContent())?.trim() ?? "";
  expect(url).toContain("/partner-invite/");
  return new URL(url).pathname;
}

async function freshPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext(CONTEXT_OPTIONS);
  const page = await context.newPage();
  await page.addInitScript(() => window.localStorage.setItem("awz_cookie_pref_v1", "accepted"));
  return page;
}

test.describe("partner page", () => {
  test.skip(!CAN_SET_BILLING, "needs a local database to make a super admin and seed charges");

  test("a new partner opens their link, makes an account and sees only their own numbers", async ({
    page,
    request,
    browser,
  }) => {
    test.setTimeout(120_000);
    await superAdmin(page, request);
    const who = unique("new");
    const partnerId = await createPartner(page, who);
    const storeName = await seedStore(request, partnerId);
    const otherId = await createPartner(page, unique("other"));
    const otherStore = await seedStore(request, otherId);

    const linkPath = await makeLinkInAdmin(page, who.name);

    const partner = await freshPage(browser);
    await partner.goto(linkPath);
    await expect(partner.getByRole("heading", { name: "Your partner page" })).toBeVisible();
    await expect(partner.getByText(who.name)).toBeVisible();
    const email = `${who.code}@example.com`;
    await partner.getByLabel("Your name").fill("Priya Partner");
    await partner.getByLabel("Email").fill(email);
    await partner.getByLabel("Password", { exact: true }).fill(E2E_PASSWORD);
    await partner.getByLabel("Confirm password").fill(E2E_PASSWORD);
    await partner.getByLabel(/18 or older and agree to the/).check();
    await partner.getByLabel(/using my name and contact details to run my partner account/).check();
    await partner.getByRole("button", { name: "Create my account" }).click();

    await partner.waitForURL((u) => u.pathname === "/partner", { timeout: 45_000 });
    await expect(partner.getByRole("heading", { name: "Partner page", level: 1 })).toBeVisible();
    await expect(partner.getByText(`/go/${who.code}`, { exact: false }).first()).toBeVisible();
    await expect(partner.getByRole("img", { name: "QR code for your link" })).toBeVisible();
    const money = partner.getByRole("region", { name: "Your earnings" });
    await expect(money.getByText("₹1,000.00").first()).toBeVisible();
    const stores = partner.getByRole("region", { name: "Stores you brought" });
    await expect(stores.getByText(storeName)).toBeVisible();
    await expect(stores.getByText("On free trial")).toBeVisible();
    await expect(partner.getByText(otherStore)).toHaveCount(0);
    // The owner's contacts never reach the page.
    await expect(partner.getByText("+919876543210")).toHaveCount(0);
    await expect(partner.getByText("98765 43210")).toHaveCount(0);

    // A store-less partner account lands on its page, and the link worked once.
    await partner.goto("/home");
    await expect(partner).toHaveURL(/\/partner$/);
    await partner.goto(linkPath);
    await expect(partner.getByRole("heading", { name: "Invalid or expired link" })).toBeVisible();

    await page.reload();
    const card = page.locator("article").filter({ has: page.getByRole("heading", { name: who.name }) });
    await card.locator("summary", { hasText: "Partner page login" }).click();
    await expect(card.getByText(`Signs in as ${email}`)).toBeVisible();
    await partner.context().close();
  });

  test("a seller who is also a partner links their signed-in account; one partner per account", async ({
    page,
    request,
    browser,
  }) => {
    test.setTimeout(120_000);
    await superAdmin(page, request);
    const first = unique("seller");
    await createPartner(page, first);
    const second = unique("second");
    await createPartner(page, second);
    const firstLink = await makeLinkInAdmin(page, first.name);
    const secondLink = await makeLinkInAdmin(page, second.name);

    const seller = await freshPage(browser);
    await createVendorSession(seller, seller.request, "pp-seller");
    await seller.goto(firstLink);
    await seller.getByRole("button", { name: "Open my partner page" }).click();
    await seller.waitForURL((u) => u.pathname === "/partner");
    await expect(seller.getByText(first.name)).toBeVisible();

    await seller.goto(secondLink);
    await seller.getByRole("button", { name: "Open my partner page" }).click();
    await expect(seller.getByRole("alert").filter({ hasText: "already opens another partner page" })).toBeVisible();
    // A seller's /home is still their store.
    await seller.goto("/home");
    await expect(seller).not.toHaveURL(/\/partner$/);
    await seller.context().close();
  });

  test("an account with no partner gets 404; signed out goes to sign-in and back", async ({ page, request, browser }) => {
    await createVendorSession(page, request, "pp-nobody");
    const res = await page.goto("/partner");
    expect(res?.status()).toBe(404);

    const anon = await freshPage(browser);
    await anon.goto("/partner");
    await expect(anon).toHaveURL(/\/sign-in\?callbackUrl=%2Fpartner$/);
    await anon.context().close();
  });
});
