import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

import { CAN_SET_BILLING, getAffiliateReferral, seedPartnerCharge, setPlatformRole } from "./helpers/billing-db";
import { E2E_PASSWORD, createVendorSession } from "./helpers/vendor";

/**
 * /admin/affiliates in the browser (the partners QA fixes, D1–D6): field-level
 * validation on the partner form, the decimal comma, the "for as long as the
 * store pays" toggle, copy link, edit, stop sign-ups, the payout panel's ₹500
 * minimum, and archive / restore. The API rules are in affiliates.spec.ts and
 * lib/__tests__/affiliate-payout.db.test.ts. Writes vendors and partners, so
 * local throwaway databases only.
 */

function unique(label: string) {
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  return { code: `e2e-ui-${label}-${suffix}`.slice(0, 40), name: `E2E UI ${label} ${suffix}` };
}

async function superAdmin(page: Page, request: APIRequestContext, label: string) {
  const admin = await createVendorSession(page, request, label);
  await setPlatformRole(admin.email, "SUPER_ADMIN");
}

async function createPartner(page: Page, who: ReturnType<typeof unique>, extra: Record<string, unknown> = {}) {
  const res = await page.request.post("/api/admin/affiliates", {
    data: { code: who.code, name: who.name, sharePercent: "20", shareMonths: 12, ...extra },
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { data: { id: string } }).data.id;
}

/** A store the partner brought that paid ₹5,900 incl. GST `ageDays` ago: ₹1,000 at 20%. */
async function seedEarning(request: APIRequestContext, partnerId: string, ageDays: number) {
  const s = unique("store");
  const res = await request.post("/api/auth/register", {
    data: {
      email: `${s.code}@example.com`,
      password: E2E_PASSWORD,
      acceptedTerms: true,
      acceptedPrivacy: true,
      name: "E2E Partner Store",
      stallName: s.name,
      storeHandle: s.code,
      stallType: "HOME_KITCHEN",
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const { vendorId } = (await res.json()) as { vendorId: string };
  await seedPartnerCharge(partnerId, vendorId, 590_000, ageDays);
}

/** One of a partner card's disclosure sections, opened. */
async function openSection(card: Locator, title: string): Promise<Locator> {
  const details = card.locator("details").filter({ has: card.page().locator("summary", { hasText: title }) });
  if ((await details.getAttribute("open")) === null) await details.locator("summary").click();
  await expect(details).toHaveAttribute("open", "");
  return details;
}

/** The message line under a field, as aria-describedby names it. */
async function messageOf(field: Locator): Promise<Locator> {
  const id = await field.getAttribute("aria-describedby");
  expect(id, "every field names its message line").toBeTruthy();
  return field.page().locator(`[id="${id}"]`);
}

async function expectFieldError(field: Locator, text: string) {
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(await messageOf(field)).toHaveText(text);
}

test.describe("admin partners UI", () => {
  test.skip(!CAN_SET_BILLING, "needs a local database to make a super admin and seed charges");

  test("the new-partner form explains each field, accepts a decimal comma and a taken code lands on its field", async ({
    page,
    request,
  }) => {
    // ~45 browser steps: past the 60 s default with two workers on a slow runner (seen locally at 65 s).
    test.setTimeout(120_000);
    await superAdmin(page, request, "partners-ui-form");
    const taken = unique("taken");
    await createPartner(page, taken);

    await page.goto("/admin/affiliates");
    const form = page.getByRole("region", { name: "New partner" });
    const name = form.getByLabel("Name");
    const code = form.getByLabel("Link code");
    const email = form.getByLabel(/^Email/);
    const phone = form.getByLabel(/^Phone/);
    const share = form.getByLabel("Share of each payment, excl. GST (%)");
    const months = form.getByLabel("Months from the store's first payment");
    const preview = form.locator("fieldset > p[aria-live=polite]");

    // Untouched: hints, no errors, and the generic preview hint only because a field is empty.
    await expect(share).not.toHaveAttribute("aria-invalid", "true");
    await expect(await messageOf(share)).toHaveText("0.01 to 50, up to two decimals.");
    // A new partner starts at 10% for as long as the store pays.
    const forever = form.getByLabel("For as long as the store pays");
    await expect(forever).toBeChecked();
    await expect(months).toBeDisabled();
    await expect(preview).toHaveText("Pays 10% for as long as the store pays.");
    await forever.uncheck();
    await expect(months).toHaveValue("12");
    await expect(preview).toHaveText("Pays 10% for 12 months.");
    await share.fill("");
    await expect(preview).toHaveText("Enter a share and a number of months.");

    // Submit with everything empty: errors on every required field, focus on the first.
    await form.getByRole("button", { name: "Add partner" }).click();
    await expect(name).toBeFocused();
    await expectFieldError(name, "Enter the partner's name.");
    await expectFieldError(code, "Enter a link code.");
    await expectFieldError(share, "Enter a share.");

    // Each invalid value says why under its own field, on leaving it.
    await email.fill("not-an-email");
    await email.blur();
    await expectFieldError(email, "Enter a valid email.");
    await phone.fill("98765");
    await phone.blur();
    await expectFieldError(phone, "Enter a 10-digit Indian mobile number.");
    await share.fill("75");
    await share.blur();
    await expectFieldError(share, "Share must be between 0.01 and 50.");
    await expect(preview).toHaveText("");
    await share.fill("33.333");
    await expectFieldError(share, "Use at most two decimals.");
    await months.fill("61");
    await months.blur();
    await expectFieldError(months, "Months must be a whole number from 1 to 60.");

    // Fixing a field clears its error; the phone is shown as it will be saved.
    await phone.fill("098765 43210");
    await phone.blur();
    await expect(phone).toHaveValue("+919876543210");
    await expect(phone).not.toHaveAttribute("aria-invalid", "true");
    await email.fill("");
    await expect(email).not.toHaveAttribute("aria-invalid", "true");

    // "12,5" is 12.5%.
    await share.fill("12,5");
    await months.fill("24");
    await expect(preview).toHaveText("Pays 12.5% for 24 months.");
    await expect(share).not.toHaveAttribute("aria-invalid", "true");

    // A code another partner has comes back from the server onto the code field.
    const fresh = unique("fresh");
    await name.fill(fresh.name);
    await code.fill(taken.code);
    await form.getByRole("button", { name: "Add partner" }).click();
    await expect(code).toBeFocused();
    await expectFieldError(code, "Another partner already has that code.");

    await code.fill(fresh.code);
    await expect(code).not.toHaveAttribute("aria-invalid", "true");
    await form.getByRole("button", { name: "Add partner" }).click();
    const card = page.getByRole("article", { name: fresh.name });
    await expect(card).toBeVisible();
    await expect(card.getByText("12.5% for 24 months · 0 signed up · 0 paying")).toBeVisible();
    await expect(card.getByText("+919876543210")).toBeVisible();
    // The form is ready for the next partner.
    await expect(name).toHaveValue("");
  });

  test("edit: the forever toggle clears and restores the months, saves, copies the link and stops sign-ups", async ({
    page,
    request,
    context,
  }) => {
    await superAdmin(page, request, "partners-ui-edit");
    const who = unique("edit");
    await createPartner(page, who);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);

    await page.goto("/admin/affiliates");
    const card = page.getByRole("article", { name: who.name });

    await card.getByRole("button", { name: "Copy link" }).click();
    await expect(card.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(new RegExp(`/go/${who.code}$`));

    const edit = await openSection(card, "Edit details and terms");
    const months = edit.getByLabel("Months from the store's first payment");
    const forever = edit.getByLabel("For as long as the store pays");
    const share = edit.getByLabel("Share of each payment, excl. GST (%)");
    const preview = edit.locator("fieldset > p[aria-live=polite]");
    await expect(months).toHaveValue("12");

    await forever.check();
    await expect(months).toBeDisabled();
    await expect(months).toHaveValue("");
    await expect(preview).toContainText("Pays 20% for as long as the store pays.");
    await forever.uncheck();
    await expect(months).toBeEnabled();
    await expect(months).toHaveValue("12");

    // An invalid edit is caught before anything is sent.
    await share.fill("60");
    await edit.getByRole("button", { name: "Save changes" }).click();
    await expect(share).toBeFocused();
    await expectFieldError(share, "Share must be between 0.01 and 50.");

    await share.fill("15");
    await months.fill("6");
    await edit.getByLabel(/^Phone/).fill("98765 43210");
    await edit.getByRole("button", { name: "Save changes" }).click();
    await expect(edit.getByRole("status")).toHaveText("Saved.");
    await expect(card.getByText("15% for 6 months · 0 signed up · 0 paying")).toBeVisible();
    await expect(card.getByText("+919876543210")).toBeVisible();

    await card.getByRole("button", { name: "Stop new sign-ups" }).click();
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    await dialog.getByRole("button", { name: "Stop new sign-ups" }).click();
    await expect(card.getByText(/^Stopped \d{2}\/\d{2}\/\d{4}$/)).toBeVisible();
    await expect(card.getByRole("button", { name: "Resume new sign-ups" })).toBeVisible();
  });

  test("the payout panel is disabled below ₹500 and records a payout above it", async ({ page, request }) => {
    await superAdmin(page, request, "partners-ui-pay");
    const who = unique("pay");
    const partnerId = await createPartner(page, who);

    await page.goto("/admin/affiliates");
    const card = page.getByRole("article", { name: who.name });
    let payout = await openSection(card, "Record a payout");
    await expect(payout.getByText("Payable balance ₹0.00 is below the ₹500.00 payout minimum.")).toBeVisible();
    await expect(payout.getByRole("button", { name: "Record payout" })).toBeDisabled();
    await expect(payout.getByLabel("Amount settled (₹)")).toBeDisabled();
    await expect(payout.getByLabel("Transfer reference (UTR)")).toBeDisabled();

    await seedEarning(request, partnerId, 40);
    await page.reload();
    payout = await openSection(card, "Record a payout");
    await expect(payout.getByText(/below the .* payout minimum/)).toHaveCount(0);
    const amount = payout.getByLabel("Amount settled (₹)");
    const reference = payout.getByLabel("Transfer reference (UTR)");
    await expect(amount).toBeEnabled();

    // More than payable is flagged on the amount, before anything is sent.
    await amount.fill("1,200");
    await amount.blur();
    await expectFieldError(amount, "Amount is more than the payable balance, ₹1,000.00.");

    await amount.fill("1,000");
    await payout.getByLabel(/^TDS withheld/).fill("20");
    await payout.getByRole("radio", { name: "IMPS" }).check();
    await reference.fill("utr-ui-1");
    await payout.getByRole("button", { name: "Record payout" }).click();
    await expect(card.getByText("IMPS · UTR-UI-1")).toBeVisible();
    await expect(card.getByText("₹980.00")).toBeVisible();

    // Paid out: the panel is disabled again.
    await expect(payout.getByText("Payable balance ₹0.00 is below the ₹500.00 payout minimum.")).toBeVisible();
    await expect(payout.getByRole("button", { name: "Record payout" })).toBeDisabled();
  });

  test("archive: refused while money is due; an archived partner gets no sign-ups until restored", async ({
    page,
    request,
    playwright,
    baseURL,
  }) => {
    await superAdmin(page, request, "partners-ui-archive");
    const idle = unique("idle");
    await createPartner(page, idle);
    const owed = unique("owed");
    const owedId = await createPartner(page, owed);
    await seedEarning(request, owedId, 5); // ₹1,000 still in the 30-day hold

    await page.goto("/admin/affiliates");
    const mainList = page.locator('section[aria-labelledby="partner-list"]');
    const archivedSection = page.locator('section[aria-labelledby="archived-partners"]');

    // Money in the hold: the button is disabled and says why; the server refuses too.
    const owedCard = mainList.getByRole("article", { name: owed.name });
    const blocked = owedCard.getByRole("button", { name: "Archive partner" });
    await expect(blocked).toBeDisabled();
    await expect(await messageOf(blocked)).toHaveText(
      "Can't archive while money is due (payable or in the hold). Pay it out first.",
    );
    const refused = await page.request.post(`/api/admin/affiliates/${owedId}/archive`);
    expect(refused.status()).toBe(409);
    expect(await refused.json()).toEqual({ error: "affiliate_has_balance", payablePaise: 0, heldPaise: 100_000 });

    // Nothing due: archive after confirming.
    await mainList.getByRole("article", { name: idle.name }).getByRole("button", { name: "Archive partner" }).click();
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    await expect(dialog.getByText(`Archive ${idle.name}?`)).toBeVisible();
    await dialog.getByRole("button", { name: "Archive partner" }).click();
    await expect(mainList.getByRole("article", { name: idle.name })).toHaveCount(0);

    // Archived: their link attributes no new sign-up.
    const seller = await playwright.request.newContext({ baseURL });
    await seller.get(`/go/${idle.code}`, { maxRedirects: 0 });
    const s = unique("seller");
    const signUp = await seller.post("/api/auth/register", {
      data: {
        email: `${s.code}@example.com`,
        password: E2E_PASSWORD,
        acceptedTerms: true,
        acceptedPrivacy: true,
        name: "E2E Seller",
        stallName: s.name,
        storeHandle: s.code,
        stallType: "HOME_KITCHEN",
      },
    });
    expect(signUp.status(), await signUp.text()).toBe(201);
    expect(((await signUp.json()) as { referred: boolean }).referred).toBe(false);
    expect(await getAffiliateReferral(`${s.code}@example.com`)).toBeNull();
    await seller.dispose();

    // Restore from the archived section.
    await archivedSection.locator(":scope > details > summary").click();
    const archivedCard = archivedSection.getByRole("article", { name: idle.name });
    await expect(archivedCard.getByText(/^Archived \d{2}\/\d{2}\/\d{4}$/)).toBeVisible();
    await archivedCard.getByRole("button", { name: "Restore partner" }).click();
    const restored = mainList.getByRole("article", { name: idle.name });
    await expect(restored).toBeVisible();
    await expect(restored.getByRole("button", { name: "Archive partner" })).toBeEnabled();
    await expect(restored.getByText(/^Archived/)).toHaveCount(0);
  });
});
