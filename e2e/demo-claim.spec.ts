import { expect, test, type Browser, type Page } from "@playwright/test";

import { CAN_SET_BILLING, setPlatformRole } from "./helpers/billing-db";
import { CONTEXT_OPTIONS, E2E_PASSWORD, createVendorSession, signIn } from "./helpers/vendor";

/**
 * Handing a demo store to the prospect it was built for (lib/demo-store.ts):
 * an admin makes a one-time claim link (POST …/handover), the prospect opens
 * /claim/<token>, sets a password (or proves an existing one) and becomes the
 * store's OWNER. The token is the whole credential, so: a refused attempt
 * leaves it usable, a used or voided one is dead, and a SALES user can only
 * hand over the stores they built.
 *
 * Needs DEMO_OWNER_EMAIL on the server (CI sets it) and a local throwaway
 * database to give the builder a platform role.
 */

const JSON_HEADERS = { "Content-Type": "application/json" };
const tag = Date.now().toString(36);

type Vendor = { id: string; slug: string; name: string; isDemo: boolean; trialEndsAt: string | null };

function freshEmail(label: string): string {
  return `e2e-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}

async function buildDemoStore(page: Page, ref: string): Promise<{ ref: string; name: string }> {
  const externalRef = `e2e-${tag}-${ref}-${Math.random().toString(36).slice(2, 6)}`;
  const name = `Claim ${ref} ${tag}`;
  const res = await page.request.post("/api/admin/demo-stores", {
    data: {
      external_ref: externalRef,
      profile: { name, area: `Area ${tag}`, display_phone: "+919876543210" },
      items: [{ name: "Cake", price_paise: 50000 }],
    },
    headers: JSON_HEADERS,
  });
  expect(res.status(), await res.text()).toBe(201);
  return { ref: externalRef, name };
}

async function handover(page: Page, ref: string, ownerEmail: string): Promise<string> {
  const res = await page.request.post(`/api/admin/demo-stores/${ref}/handover`, {
    data: { owner_email: ownerEmail },
    headers: JSON_HEADERS,
  });
  expect(res.status(), await res.text()).toBe(201);
  const { claim_url } = ((await res.json()) as { data: { claim_url: string } }).data;
  return new URL(claim_url).pathname.split("/").pop()!;
}

async function anonymousPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext(CONTEXT_OPTIONS);
  return ctx.newPage();
}

async function claim(page: Page, body: Record<string, unknown>) {
  return page.request.post("/api/demo-claim", { data: body, headers: JSON_HEADERS });
}

async function expectDeadLink(page: Page, token: string) {
  await page.goto(`/claim/${token}`);
  await expect(page.getByRole("heading", { name: "Invalid or expired link" })).toBeVisible();
  const again = await claim(page, { token, name: "Late", password: E2E_PASSWORD });
  expect(again.status()).toBe(400);
  expect(await again.json()).toEqual({ error: "invalid_or_expired" });
}

test.describe("demo store claim", () => {
  test.skip(!CAN_SET_BILLING, "needs a local throwaway database to give the builder a platform role");

  test("the prospect claims the store from the link and lands in it as its owner", async ({
    page,
    request,
    browser,
  }) => {
    test.slow();
    const admin = await createVendorSession(page, request, "claim-admin");
    await setPlatformRole(admin.email, "ADMIN");
    const store = await buildDemoStore(page, "page");
    const prospectEmail = freshEmail("prospect");
    const token = await handover(page, store.ref, prospectEmail);

    const prospect = await anonymousPage(browser);
    await prospect.goto(`/claim/${token}`);
    await expect(prospect.getByRole("heading", { name: `Claim ${store.name}` })).toBeVisible();
    await prospect.getByLabel("Your name").fill("E2E Prospect");
    await prospect.getByLabel("Password", { exact: true }).fill(E2E_PASSWORD);
    await prospect.getByLabel("Confirm password").fill(E2E_PASSWORD);
    await prospect.getByRole("button", { name: "Claim my store" }).click();
    await prospect.waitForURL((u) => !u.pathname.startsWith("/claim") && !u.pathname.startsWith("/sign-in"), {
      timeout: 45_000,
    });

    // Signed in, in that store, as a real (no longer demo) store on its trial.
    const me = await prospect.request.get("/api/vendor");
    expect(me.status()).toBe(200);
    const { vendor } = (await me.json()) as { vendor: Vendor };
    expect(vendor.name).toBe(store.name);
    expect(vendor.isDemo).toBe(false);
    expect(vendor.trialEndsAt).not.toBeNull();
    // OWNER: an OWNER-only write goes through.
    const ownerWrite = await prospect.request.patch("/api/vendor", {
      data: { tagline: "Claimed in e2e" },
      headers: JSON_HEADERS,
    });
    expect(ownerWrite.status(), await ownerWrite.text()).toBe(200);

    await expectDeadLink(await anonymousPage(browser), token);
    // A claimed store can't be handed over again.
    const second = await page.request.post(`/api/admin/demo-stores/${store.ref}/handover`, {
      data: { owner_email: freshEmail("second") },
      headers: JSON_HEADERS,
    });
    expect(second.status()).toBe(409);
    await prospect.context().close();
  });

  test("a refused claim leaves the link usable; an unknown token gets the same answer as a used one", async ({
    page,
    request,
    browser,
  }) => {
    const admin = await createVendorSession(page, request, "claim-admin-refusals");
    await setPlatformRole(admin.email, "ADMIN");
    const store = await buildDemoStore(page, "refusals");
    const token = await handover(page, store.ref, freshEmail("refusals"));
    const anon = await anonymousPage(browser);

    const weak = await claim(anon, { token, name: "Weak", password: "password" });
    expect(weak.status()).toBe(400);
    expect(((await weak.json()) as { error: string }).error).toBe("weak_password");

    const nameless = await claim(anon, { token, password: E2E_PASSWORD });
    expect(nameless.status()).toBe(400);
    expect(await nameless.json()).toEqual({ error: "name_required" });

    const unknown = await claim(anon, { token: "x".repeat(32), name: "Guess", password: E2E_PASSWORD });
    expect(unknown.status()).toBe(400);
    expect(await unknown.json()).toEqual({ error: "invalid_or_expired" });
    await anon.goto(`/claim/${"x".repeat(32)}`);
    await expect(anon.getByRole("heading", { name: "Invalid or expired link" })).toBeVisible();

    const ok = await claim(anon, { token, name: "Finally", password: E2E_PASSWORD });
    expect(ok.status(), await ok.text()).toBe(200);
    expect(((await ok.json()) as { data: { slug: string } }).data.slug).toBeTruthy();
    await anon.context().close();
  });

  test("an invited email that already has an account proves its password and keeps its own store", async ({
    page,
    request,
    browser,
  }) => {
    test.slow();
    const admin = await createVendorSession(page, request, "claim-admin-existing");
    await setPlatformRole(admin.email, "ADMIN");
    const store = await buildDemoStore(page, "existing");

    const sellerPage = await anonymousPage(browser);
    const seller = await createVendorSession(sellerPage, sellerPage.request, "claim-existing-seller");
    const own = ((await (await sellerPage.request.get("/api/vendor")).json()) as { vendor: Vendor }).vendor;
    const token = await handover(page, store.ref, seller.email);

    // The page asks for the existing password, not a new one.
    await sellerPage.goto(`/claim/${token}`);
    await expect(sellerPage.getByLabel("Confirm password")).toHaveCount(0);

    const wrong = await claim(sellerPage, { token, password: "Not_their_Pass9!" });
    expect(wrong.status()).toBe(401);
    expect(await wrong.json()).toEqual({ error: "wrong_password" });

    const ok = await claim(sellerPage, { token, password: seller.password });
    expect(ok.status(), await ok.text()).toBe(200);
    const { slug } = ((await ok.json()) as { data: { slug: string } }).data;

    const claimed = await sellerPage.request.get(`/api/vendor?vendor=${slug}`);
    expect(((await claimed.json()) as { vendor: Vendor }).vendor).toMatchObject({ name: store.name, isDemo: false });
    const stillOwn = await sellerPage.request.get(`/api/vendor?vendor=${own.slug}`);
    expect(((await stillOwn.json()) as { vendor: Vendor }).vendor.id).toBe(own.id);
    await sellerPage.context().close();
  });

  test("a new handover voids the earlier link", async ({ page, request, browser }) => {
    const admin = await createVendorSession(page, request, "claim-admin-void");
    await setPlatformRole(admin.email, "ADMIN");
    const store = await buildDemoStore(page, "void");
    const first = await handover(page, store.ref, freshEmail("void-first"));
    const second = await handover(page, store.ref, freshEmail("void-second"));

    const anon = await anonymousPage(browser);
    await expectDeadLink(anon, first);
    await anon.goto(`/claim/${second}`);
    await expect(anon.getByRole("heading", { name: `Claim ${store.name}` })).toBeVisible();
    await anon.context().close();
  });

  test("a SALES user can hand over only the demo stores they built", async ({ page, request, browser }) => {
    test.slow();
    const builder = await createVendorSession(page, request, "claim-sales-builder");
    await setPlatformRole(builder.email, "SALES");
    const store = await buildDemoStore(page, "sales");

    const otherPage = await anonymousPage(browser);
    const otherSales = await createVendorSession(otherPage, otherPage.request, "claim-sales-other");
    await setPlatformRole(otherSales.email, "SALES");

    // Someone else's store answers like a missing one.
    const refused = await otherPage.request.post(`/api/admin/demo-stores/${store.ref}/handover`, {
      data: { owner_email: freshEmail("sales-refused") },
      headers: JSON_HEADERS,
    });
    expect(refused.status()).toBe(404);

    await handover(page, store.ref, freshEmail("sales-ok"));
    await otherPage.context().close();
  });

  test("an admin hands over with a login they set: the new owner signs in to the store", async ({
    page,
    request,
    browser,
  }) => {
    test.slow();
    const admin = await createVendorSession(page, request, "login-handover-admin");
    await setPlatformRole(admin.email, "ADMIN");
    const store = await buildDemoStore(page, "login");
    const ownerEmail = freshEmail("login-owner");
    const url = `/api/admin/demo-stores/${store.ref}/handover/login`;

    // A weak password is refused with its reason, a bad body without Zod issues.
    const weak = await page.request.post(url, {
      data: { owner_name: "E2E Owner", owner_email: ownerEmail, password: "password" },
      headers: JSON_HEADERS,
    });
    expect(weak.status()).toBe(400);
    expect(await weak.json()).toMatchObject({ error: "weak_password" });
    const bad = await page.request.post(url, {
      data: { owner_name: "E2E Owner", owner_email: "not-an-email", password: E2E_PASSWORD },
      headers: JSON_HEADERS,
    });
    expect(bad.status()).toBe(400);
    expect(await bad.json()).toEqual({ error: "invalid_input" });
    // An email that already has an account gets a claim link instead.
    const taken = await page.request.post(url, {
      data: { owner_name: "E2E Owner", owner_email: admin.email, password: E2E_PASSWORD },
      headers: JSON_HEADERS,
    });
    expect(taken.status()).toBe(409);
    expect(await taken.json()).toMatchObject({ error: "email_in_use" });

    const res = await page.request.post(url, {
      data: { owner_name: "E2E Owner", owner_email: ownerEmail, password: E2E_PASSWORD },
      headers: JSON_HEADERS,
    });
    expect(res.status(), await res.text()).toBe(201);
    const text = await res.text();
    expect(text).not.toContain(E2E_PASSWORD);
    const { slug, email } = ((await res.json()) as { data: { slug: string; email: string } }).data;
    expect(email).toBe(ownerEmail.toLowerCase());

    // The new owner signs in with that login and lands in the store, now a real one.
    const owner = await anonymousPage(browser);
    await signIn(owner, { email: ownerEmail, password: E2E_PASSWORD, stallName: store.name });
    const me = (await (await owner.request.get("/api/vendor")).json()) as { vendor: Vendor };
    expect(me.vendor).toMatchObject({ slug, name: store.name, isDemo: false });
    const ownerWrite = await owner.request.patch("/api/vendor", {
      data: { tagline: "Handed over in e2e" },
      headers: JSON_HEADERS,
    });
    expect(ownerWrite.status(), await ownerWrite.text()).toBe(200);

    // Handed over once: neither kind of handover works again.
    const again = await page.request.post(url, {
      data: { owner_name: "Second", owner_email: freshEmail("login-second"), password: E2E_PASSWORD },
      headers: JSON_HEADERS,
    });
    expect(again.status()).toBe(409);
    await owner.context().close();
  });

  test("a SALES user can't hand over with a login", async ({ page, request }) => {
    const sales = await createVendorSession(page, request, "login-handover-sales");
    await setPlatformRole(sales.email, "SALES");
    const store = await buildDemoStore(page, "login-sales");
    const res = await page.request.post(`/api/admin/demo-stores/${store.ref}/handover/login`, {
      data: { owner_name: "E2E Owner", owner_email: freshEmail("login-sales"), password: E2E_PASSWORD },
      headers: JSON_HEADERS,
    });
    expect(res.status()).toBe(404);
  });
});
