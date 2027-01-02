import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";

import { CAN_SET_BILLING, seedPartnerCharge, setPlatformRole } from "./helpers/billing-db";
import { CONTEXT_OPTIONS, E2E_PASSWORD, createVendorSession } from "./helpers/vendor";

/** PARTNER_TERMS_ACCEPTING is set for the CI E2E jobs (lib/partner-terms.ts rule 4). */
const ACCEPTING = process.env.PARTNER_TERMS_ACCEPTING === "1";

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

  test("the partner terms are public; a partner accepts them and gets a statement to keep", async ({
    page,
    request,
    browser,
  }) => {
    test.skip(!ACCEPTING, "needs PARTNER_TERMS_ACCEPTING=1 on the server (set in CI)");
    test.setTimeout(120_000);

    const anon = await freshPage(browser);
    const terms = await anon.goto("/partner-terms");
    expect(terms?.status()).toBe(200);
    await expect(anon.getByRole("heading", { name: "Partner terms", level: 1 })).toBeVisible();
    await expect(anon.getByRole("heading", { name: /Ending the arrangement/ })).toBeVisible();
    const version = ((await anon.getByText(/^Version \d{4}-\d{2}-\d{2}/).textContent()) ?? "").match(/\d{4}-\d{2}-\d{2}/)?.[0];
    expect(version).toBeTruthy();
    await anon.goto("/partner/statement");
    await expect(anon).toHaveURL(/\/sign-in\?callbackUrl=%2Fpartner%2Fstatement$/);
    await anon.context().close();

    await superAdmin(page, request);
    const who = unique("terms");
    const partnerId = await createPartner(page, who);
    const storeName = await seedStore(request, partnerId);
    const link = await makeLinkInAdmin(page, who.name);

    const partner = await freshPage(browser);
    await createVendorSession(partner, partner.request, "pp-terms");
    await partner.goto(link);
    await partner.getByRole("button", { name: "Open my partner page" }).click();
    await partner.waitForURL((u) => u.pathname === "/partner");

    const section = partner.getByRole("region", { name: "Your partner terms" });
    const accept = section.getByRole("button", { name: "Accept the partner terms" });
    await expect(accept).toBeDisabled();
    await section.getByLabel(new RegExp(`I have read the partner terms \\(version ${version}\\)`)).check();
    await accept.click();
    await expect(section.getByText(`(version ${version}) on`)).toBeVisible();
    await expect(section.getByRole("button", { name: "Email me a copy" })).toBeVisible();

    // Accepting twice is harmless: same record, 200.
    const again = await partner.request.post("/api/partner/terms", { data: { version } });
    expect(again.status()).toBe(200);
    // A stale version is refused.
    const stale = await partner.request.post("/api/partner/terms", { data: { version: "2020-01-01" } });
    expect(stale.status()).toBe(409);

    await section.getByRole("link", { name: "Statement to print or save" }).click();
    await partner.waitForURL((u) => u.pathname === "/partner/statement");
    await expect(partner.getByRole("heading", { name: "Partner statement", level: 1 })).toBeVisible();
    await expect(partner.getByText(who.name)).toBeVisible();
    await expect(partner.getByText(who.code, { exact: true })).toBeVisible();
    await expect(partner.getByText(new RegExp(`version ${version}, accepted`))).toBeVisible();
    await expect(partner.getByRole("cell", { name: storeName })).toBeVisible();
    await expect(partner.getByRole("button", { name: "Print or save as PDF" })).toBeVisible();
    await expect(partner.getByText("+919876543210")).toHaveCount(0);

    await page.goto("/admin/affiliates");
    const card = page.locator("article").filter({ has: page.getByRole("heading", { name: who.name }) });
    await expect(card.getByText(new RegExp(`Partner terms: version ${version} accepted`))).toBeVisible();
    await partner.context().close();
  });

  test("the admin ends a partnership: final, recorded, and the partner sees it on their page and statement", async ({
    page,
    request,
    browser,
  }) => {
    test.setTimeout(120_000);
    await superAdmin(page, request);
    const who = unique("end");
    const partnerId = await createPartner(page, who);
    await seedStore(request, partnerId);
    const link = await makeLinkInAdmin(page, who.name);

    const partner = await freshPage(browser);
    await createVendorSession(partner, partner.request, "pp-end");
    await partner.goto(link);
    await partner.getByRole("button", { name: "Open my partner page" }).click();
    await partner.waitForURL((u) => u.pathname === "/partner");

    // A store owner who isn't a platform admin can't end anyone's partnership.
    const outsider = await partner.request.post(`/api/admin/affiliates/${partnerId}/end`, {
      data: { endedBy: "our_decision", confirmCode: who.code },
    });
    expect(outsider.status()).toBe(404);

    await page.goto("/admin/affiliates");
    const card = page.locator("article").filter({ has: page.getByRole("heading", { name: who.name }) });
    await card.locator("summary", { hasText: "End the partnership" }).click();
    await card.getByRole("radio", { name: "We are ending it: the conduct rules were broken" }).check();
    await card.getByLabel(/Type .* to confirm/).fill(who.code);
    await card.getByRole("button", { name: "End the partnership" }).click();
    // A conduct ending needs a reason before it asks to confirm.
    await expect(card.getByText(/Write why, in at least 10 characters/)).toBeVisible();
    await card.getByRole("radio", { name: "The partner asked to end it" }).check();
    await card.getByRole("button", { name: "End the partnership" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "End the partnership" }).click();

    await expect(card.getByText(/Partnership ended \d{2}\/\d{2}\/\d{4}: the partner asked to end it/)).toBeVisible();
    await expect(card.getByText(/^Ended \d{2}\/\d{2}\/\d{4}/)).toBeVisible();
    await expect(card.getByRole("button", { name: "Send the final statement again" })).toBeVisible();
    await expect(card.getByRole("button", { name: /new sign-ups/ })).toHaveCount(0);
    await expect(card.locator("summary", { hasText: "End the partnership" })).toHaveCount(0);

    // Final: no second ending, and the link can't be resumed.
    const twice = await page.request.post(`/api/admin/affiliates/${partnerId}/end`, {
      data: { endedBy: "our_decision", confirmCode: who.code },
    });
    expect(twice.status()).toBe(409);
    const resume = await page.request.patch(`/api/admin/affiliates/${partnerId}`, { data: { stopped: false } });
    expect(resume.status()).toBe(409);
    expect(((await resume.json()) as { error: string }).error).toBe("affiliate_ended");

    await partner.reload();
    await expect(partner.getByText(/Your partnership ended on \d{2}\/\d{2}\/\d{4} \(\s*you asked to end it\)/)).toBeVisible();
    await expect(partner.getByText("Stores you already brought keep earning", { exact: false })).toBeVisible();
    await partner.goto("/partner/statement");
    await expect(partner.getByText(/ended \d{2}\/\d{2}\/\d{4} \(you asked to end it\)/)).toBeVisible();
    await expect(partner.getByText("not counting new sign-ups")).toBeVisible();
    await partner.context().close();
  });

  test("the admin emails a sign-in link after confirming the address; a changed address is refused", async ({
    page,
    request,
    browser,
  }) => {
    await superAdmin(page, request);
    const who = unique("pp-welcome");
    const email = `${who.code}@example.com`;
    const res = await page.request.post("/api/admin/affiliates", {
      data: { code: who.code, name: who.name, email, sharePercent: "20", shareMonths: 12 },
    });
    expect(res.status(), await res.text()).toBe(201);
    const partnerId = ((await res.json()) as { data: { id: string } }).data.id;

    // A stale address never sends and never voids anything.
    const stale = await page.request.post(`/api/admin/affiliates/${partnerId}/login`, {
      data: { confirmEmail: "someone-else@example.com" },
    });
    expect(stale.status()).toBe(409);
    expect(((await stale.json()) as { error: string }).error).toBe("partner_email_changed");

    await page.goto("/admin/affiliates");
    const card = page.locator("article").filter({ has: page.getByRole("heading", { name: who.name }) });
    await card.locator("summary", { hasText: "Partner page login" }).click();
    await expect(card.getByRole("button", { name: "Make a link to copy" })).toBeVisible();
    await card.getByRole("button", { name: "Email a sign-in link" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(email);
    await expect(dialog).toContainText("whoever opens the link gets their partner page");
    await dialog.getByRole("button", { name: "Send the email" }).click();

    // No mail provider in the test run: the link is still made and shown to send by hand.
    const made = card.getByRole("status").filter({ hasText: "/partner-invite/" });
    await expect(made).toContainText(email);
    const url = (await made.locator(".font-mono").textContent())?.trim() ?? "";
    const invite = await freshPage(browser);
    await invite.goto(new URL(url).pathname);
    await expect(invite.getByText(who.name).first()).toBeVisible();
    await invite.context().close();
  });

  test("a partner adds their payout details; the admin sees masks, a change warning, and reveals them on record", async ({
    page,
    request,
    browser,
  }) => {
    test.setTimeout(120_000);
    await superAdmin(page, request);
    const who = unique("pp-payto");
    const partnerId = await createPartner(page, who);
    await seedStore(request, partnerId);
    const linkPath = await makeLinkInAdmin(page, who.name);

    const partner = await freshPage(browser);
    await partner.goto(linkPath);
    await partner.getByLabel("Your name").fill("Ravi Partner");
    await partner.getByLabel("Email").fill(`${who.code}@example.com`);
    await partner.getByLabel("Password", { exact: true }).fill(E2E_PASSWORD);
    await partner.getByLabel("Confirm password").fill(E2E_PASSWORD);
    await partner.getByLabel(/18 or older and agree to the/).check();
    await partner.getByLabel(/using my name and contact details to run my partner account/).check();
    await partner.getByRole("button", { name: "Create my account" }).click();
    await partner.waitForURL((u) => u.pathname === "/partner", { timeout: 45_000 });

    const section = partner.getByRole("region", { name: "Payout details" });
    await expect(section).toBeVisible();
    // A bank account: the number is typed twice, and a slip is caught on the second field.
    await section.getByRole("radio", { name: "Bank account" }).check();
    await section.getByLabel("Account holder's name").fill("Ravi Kumar");
    await section.getByLabel("Account number", { exact: true }).fill("123456789012");
    await section.getByLabel("Account number again").fill("123456789013");
    await section.getByLabel("IFSC").fill("hdfc0001234");
    await section.getByRole("button", { name: "Save where we pay you" }).click();
    await expect(section.getByText("The two account numbers don't match")).toBeVisible();
    await section.getByLabel("Account number again").fill("123456789012");
    await section.getByRole("button", { name: "Save where we pay you" }).click();
    await expect(section.getByTestId("payto-current")).toContainText("••••9012");
    await expect(section.getByTestId("payto-current")).toContainText("HDFC0001234");
    await expect(section.getByText("123456789012")).toHaveCount(0);

    // Replacing it with a UPI ID is a change the admin is warned about.
    await section.getByRole("button", { name: "Change" }).first().click();
    await section.getByRole("radio", { name: "UPI", exact: true }).check();
    await section.getByLabel("UPI ID").fill("ravi.k@okhdfc");
    await section.getByRole("button", { name: "Save where we pay you" }).click();
    await expect(section.getByTestId("payto-current")).toContainText("r•••@okhdfc");

    await section.getByRole("button", { name: "Add PAN" }).click();
    await section.getByLabel("PAN", { exact: true }).fill("abcde1234f");
    await section.getByLabel("Name on the PAN card").fill("Ravi Kumar");
    await section.getByRole("button", { name: "Save PAN and GST" }).click();
    await expect(section.getByTestId("tax-current")).toContainText("••••••234F");
    await expect(partner.getByText("ABCDE1234F")).toHaveCount(0);

    // Only a platform admin can reveal: the partner's own session gets 404.
    const forged = await partner.request.post(`/api/admin/affiliates/${partnerId}/payout-details/reveal`);
    expect(forged.status()).toBe(404);

    await page.goto("/admin/affiliates");
    const card = page.locator("article").filter({ has: page.getByRole("heading", { name: who.name }) });
    const masked = card.getByTestId("payout-details-masked");
    await expect(masked).toContainText("r•••@okhdfc");
    await expect(masked).toContainText("••••••234F");
    await expect(masked).toContainText("confirm with the partner before paying");
    await expect(card.getByText("ravi.k@okhdfc")).toHaveCount(0);

    await card.locator("summary", { hasText: "Record a payout" }).click();
    const onFile = card.getByTestId("payout-on-file");
    await expect(onFile).toContainText("Pay to: UPI r•••@okhdfc");
    await expect(onFile).toContainText("The account to pay was changed on");
    await expect(onFile).toContainText("PAN on file");

    await masked.getByRole("button", { name: `Show ${who.name}'s payout details` }).click();
    const revealed = card.getByTestId("payout-details-revealed");
    await expect(revealed).toContainText("ravi.k@okhdfc");
    await expect(revealed).toContainText("ABCDE1234F");
    await revealed.getByRole("button", { name: "Hide" }).click();
    await expect(card.getByText("ravi.k@okhdfc")).toHaveCount(0);
    await partner.context().close();
  });

  test("an account with no partner gets 404; signed out goes to sign-in and back", async ({ page, request, browser }) => {
    await createVendorSession(page, request, "pp-nobody");
    const res = await page.goto("/partner");
    expect(res?.status()).toBe(404);
    expect((await page.goto("/partner/statement"))?.status()).toBe(404);
    expect((await page.request.post("/api/partner/terms/email")).status()).toBe(404);

    const anon = await freshPage(browser);
    await anon.goto("/partner");
    await expect(anon).toHaveURL(/\/sign-in\?callbackUrl=%2Fpartner$/);
    await anon.context().close();
  });
});
