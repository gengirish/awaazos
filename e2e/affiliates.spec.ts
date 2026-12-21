import { expect, test, type APIRequestContext } from "@playwright/test";

import {
  CAN_SET_BILLING,
  getAffiliateReferral,
  getVendorReferral,
  seedPartnerCharge,
  setPlatformRole,
} from "./helpers/billing-db";
import { E2E_PASSWORD, createVendorSession } from "./helpers/vendor";

/**
 * Partners (lib/affiliate.ts): /go/<code> keeps the code in a cookie without a
 * database read, sign-up attributes the store once with the partner's terms at
 * that moment, and /admin/affiliates (SUPER_ADMIN) records payouts. Writes
 * vendors, so local throwaway databases only.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

function unique(label: string) {
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  return {
    email: `e2e-aff-${label}-${suffix}@example.com`,
    handle: `e2e-aff-${label}-${suffix}`.slice(0, 40),
    stallName: `E2E aff ${label} ${suffix}`,
    code: `e2e-${label}-${suffix}`.slice(0, 40),
  };
}

async function register(request: APIRequestContext, who: ReturnType<typeof unique>, extra: Record<string, unknown> = {}) {
  const res = await request.post("/api/auth/register", {
    data: {
      email: who.email,
      password: E2E_PASSWORD,
      acceptedTerms: true,
      acceptedPrivacy: true,
      name: "E2E Aff",
      stallName: who.stallName,
      storeHandle: who.handle,
      stallType: "HOME_KITCHEN",
      ...extra,
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as { vendorId: string; vendorSlug: string; referred: boolean };
}

test.describe("partners", () => {
  test.skip(!CAN_SET_BILLING, "needs a local database to make a super admin and read the rows");

  test("a sign-up through a partner link is theirs, on the terms of that moment", async ({ page, request, playwright, baseURL }) => {
    const admin = await createVendorSession(page, request, "aff-admin");
    await setPlatformRole(admin.email, "SUPER_ADMIN");

    const partner = unique("p");
    const created = await page.request.post("/api/admin/affiliates", {
      data: { code: partner.code, name: "E2E Partner", email: partner.email, sharePercent: "22.5", shareMonths: 6 },
    });
    expect(created.status(), await created.text()).toBe(201);
    const { data } = (await created.json()) as { data: { id: string; code: string } };
    expect(data.code).toBe(partner.code);

    const taken = await page.request.post("/api/admin/affiliates", {
      data: { code: partner.code, name: "Again", sharePercent: "20", shareMonths: 12 },
    });
    expect(taken.status()).toBe(409);
    expect(await taken.json()).toEqual({ error: "affiliate_code_taken" });

    // A seller opens the link in their own browser.
    const seller = await playwright.request.newContext({ baseURL });
    const go = await seller.get(`/go/${partner.code}?to=/pricing`, { maxRedirects: 0 });
    expect(go.status()).toBe(307);
    expect(new URL(go.headers()["location"]!).pathname).toBe("/pricing");
    expect(go.headers()["set-cookie"]).toContain("awz_via=");

    const first = unique("s1");
    const signedUp = await register(seller, first, { phone: "+919812345611" });
    expect(signedUp.referred).toBe(true);
    expect(await getAffiliateReferral(first.email)).toEqual({ affiliateId: data.id, shareBps: 2250, shareMonths: 6 });
    const row = await getVendorReferral(first.email);
    expect(row.referredByVendorId).toBeNull();
    // A partner's store gets the usual 30-day trial, not the seller referral's 60.
    const trialDays = ((row.trialEndsAt?.getTime() ?? 0) - Date.now()) / DAY_MS;
    expect(trialDays).toBeGreaterThan(29);
    expect(trialDays).toBeLessThan(31);
    await seller.dispose();

    // New terms apply to the next store only.
    const patched = await page.request.patch(`/api/admin/affiliates/${data.id}`, {
      data: { sharePercent: "15", shareMonths: null },
    });
    expect(patched.status(), await patched.text()).toBe(200);
    const next = await playwright.request.newContext({ baseURL });
    await next.get(`/go/${partner.code}`, { maxRedirects: 0 });
    const second = unique("s2");
    await register(next, second);
    expect(await getAffiliateReferral(second.email)).toEqual({ affiliateId: data.id, shareBps: 1500, shareMonths: null });
    expect((await getAffiliateReferral(first.email))?.shareBps).toBe(2250);

    // The partner signing themselves up, or a stopped partner, attributes nothing.
    await next.get(`/go/${partner.code}`, { maxRedirects: 0 });
    const self = await register(next, { ...unique("self"), email: partner.email });
    expect(self.referred).toBe(false);
    expect(await getAffiliateReferral(partner.email)).toBeNull();

    expect((await page.request.patch(`/api/admin/affiliates/${data.id}`, { data: { stopped: true } })).status()).toBe(200);
    await next.get(`/go/${partner.code}`, { maxRedirects: 0 });
    const afterStop = unique("s3");
    expect((await register(next, afterStop)).referred).toBe(false);
    expect(await getAffiliateReferral(afterStop.email)).toBeNull();
    await next.dispose();
  });

  test("a store's ?ref= opened after the partner link wins, and a bad ?to= goes home", async ({ page, request, playwright, baseURL }) => {
    const admin = await createVendorSession(page, request, "aff-admin2");
    await setPlatformRole(admin.email, "SUPER_ADMIN");
    const partner = unique("q");
    expect(
      (
        await page.request.post("/api/admin/affiliates", {
          data: { code: partner.code, name: "E2E Partner Q", sharePercent: "20", shareMonths: 12 },
        })
      ).status(),
    ).toBe(201);

    const referrer = unique("r");
    const r = await register(request, referrer, { phone: "+919812345621" });

    const seller = await playwright.request.newContext({ baseURL });
    const go = await seller.get(`/go/${partner.code}?to=//evil.example`, { maxRedirects: 0 });
    expect(new URL(go.headers()["location"]!).pathname).toBe("/");
    const who = unique("t");
    await register(seller, who, { ref: r.vendorSlug, refAt: Date.now() + 1000, phone: "+919812345622" });
    expect((await getVendorReferral(who.email)).referredByVendorId).toBe(r.vendorId);
    expect(await getAffiliateReferral(who.email)).toBeNull();
    await seller.dispose();

    // A malformed code sets no cookie.
    const junk = await playwright.request.newContext({ baseURL });
    const bad = await junk.get("/go/NO!", { maxRedirects: 0 });
    expect(bad.status()).toBe(307);
    expect(bad.headers()["set-cookie"] ?? "").not.toContain("awz_via=");
    await junk.dispose();
  });

  test("payouts are recorded, listed and deleted on /admin/affiliates", async ({ page, request }) => {
    const admin = await createVendorSession(page, request, "aff-admin3");
    await setPlatformRole(admin.email, "SUPER_ADMIN");
    const partner = unique("pay");
    const created = await page.request.post("/api/admin/affiliates", {
      data: { code: partner.code, name: `E2E Payee ${partner.handle}`, sharePercent: "20", shareMonths: 12 },
    });
    const { data } = (await created.json()) as { data: { id: string } };

    const future = new Date(Date.now() + 3 * DAY_MS).toISOString().slice(0, 10);
    const tooLate = await page.request.post(`/api/admin/affiliates/${data.id}/payouts`, {
      data: { grossRupees: "500", method: "upi", reference: "UTR-E2E-1", paidOn: future },
    });
    expect(tooLate.status()).toBe(400);
    expect(await tooLate.json()).toEqual({ error: "bad_paid_on" });

    const today = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const pay = (body: Record<string, string>) =>
      page.request.post(`/api/admin/affiliates/${data.id}/payouts`, {
        data: { method: "imps", paidOn: today, ...body },
      });

    // Nothing earned yet: the server refuses, whatever the form sends (rule 8).
    const nothing = await pay({ grossRupees: "500", reference: "UTR-E2E-0" });
    expect(nothing.status()).toBe(409);
    expect(await nothing.json()).toEqual({ error: "payout_below_minimum", payablePaise: 0 });

    // A store of theirs paid ₹5,900 incl. GST 40 days ago: 20% of ₹5,000 = ₹1,000 payable.
    const store = await register(request, unique("paystore"));
    await seedPartnerCharge(data.id, store.vendorId, 590_000, 40);

    const over = await pay({ grossRupees: "1,000.01", reference: "UTR-E2E-1" });
    expect(over.status()).toBe(409);
    expect(await over.json()).toEqual({ error: "payout_over_payable", payablePaise: 100_000 });

    const paid = await pay({ grossRupees: "1,000", tdsRupees: "20", reference: "utr-e2e-2" });
    expect(paid.status(), await paid.text()).toBe(201);
    const payout = (await paid.json()) as { data: { id: string } };

    // The same transfer again (any case) is one payout, not two.
    const twice = await pay({ grossRupees: "1,000", reference: "UTR-E2E-2" });
    expect(twice.status()).toBe(409);
    expect(await twice.json()).toEqual({ error: "payout_reference_taken" });

    await page.goto("/admin/affiliates");
    const card = page.getByRole("article", { name: `E2E Payee ${partner.handle}` });
    await expect(card).toBeVisible();
    await expect(card.getByText("IMPS · UTR-E2E-2")).toBeVisible();
    await expect(card.getByText("20% for 12 months · 1 signed up · 1 paying")).toBeVisible();
    await expect(card.getByText("₹980.00")).toBeVisible(); // sent: ₹1,000 − ₹20 TDS

    const gone = await page.request.delete(`/api/admin/affiliates/${data.id}/payouts/${payout.data.id}`);
    expect(await gone.json()).toEqual({ success: true });
    const again = await page.request.delete(`/api/admin/affiliates/${data.id}/payouts/${payout.data.id}`);
    expect(again.status()).toBe(404);
    // Its amount is back on the balance, so it can be recorded again.
    const redo = await pay({ grossRupees: "1,000", reference: "UTR-E2E-2" });
    expect(redo.status(), await redo.text()).toBe(201);
  });

  test("an ADMIN below SUPER_ADMIN gets 404 on the page and the routes", async ({ page, request }) => {
    const creds = await createVendorSession(page, request, "aff-admin4");
    await setPlatformRole(creds.email, "ADMIN");
    const res = await page.request.post("/api/admin/affiliates", {
      data: { code: "e2e-nope", name: "Nope", sharePercent: "20", shareMonths: 12 },
    });
    expect(res.status()).toBe(404);
    const visit = await page.goto("/admin/affiliates");
    expect(visit?.status()).toBe(404);
  });
});
