import { expect, test } from "@playwright/test";
import { BRAND_NAME } from "../lib/brand";
import { canonicalHref, jsonLdOfType } from "./helpers/json-ld";
import { CONTEXT_OPTIONS, createMenuItem, createVendorSession } from "./helpers/vendor";

test.describe("public surfaces", () => {
  test("landing page renders hero + product badge + sign-up CTA", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(new RegExp(BRAND_NAME, "i"));
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/orders from Instagram and WhatsApp/i);
    await expect(page.getByText(/IntelliForge AI/i).first()).toBeVisible();
    await expect(page.getByRole("link", { name: /sign in/i }).first()).toBeVisible();
    await expect(page.getByRole("link", { name: /start 30 days free/i }).first()).toBeVisible();
  });

  test("landing page offers Install app, with written steps when the browser has no prompt", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: /install app/i }).click();
    const dialog = page.getByRole("dialog", { name: new RegExp(`install ${BRAND_NAME}`, "i") });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("listitem").first()).toBeVisible();
  });

  test("pricing page sells three plans: free trial, then Lite, Starter or Pro", async ({ page }) => {
    await page.goto("/pricing");
    await expect(page.getByRole("heading", { name: /^lite$/i })).toBeVisible();
    await expect(page.getByRole("heading", { name: /^starter$/i })).toBeVisible();
    await expect(page.getByRole("heading", { name: /^pro$/i })).toBeVisible();
    await expect(page.getByText("Best value", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("30 days free");
    // Exact: the FAQ below repeats the price inside a sentence.
    await expect(page.getByText("₹6,490/yr + GST", { exact: true })).toBeVisible();
    await expect(page.getByText(/2 months free/i).first()).toBeVisible();
    // Scoped to <main>: the header carries the same call to action.
    await expect(page.getByRole("main").getByRole("link", { name: /start 30 days free/i }).first()).toHaveAttribute(
      "href",
      "/sign-up",
    );
    // Copy comes from lib/plan-copy.ts: Starter sells CSV export, and nothing
    // promises staff logins (there is no invite flow — see TODO.md §2).
    await expect(page.getByText(/CSV export/i).first()).toBeVisible();
    await expect(page.getByText(/staff/i)).toHaveCount(0);
  });

  test("FREE stays off the marketing surface", async ({ page }) => {
    await page.goto("/pricing");
    // FREE is kept only for vendors who signed up before the trial.
    await expect(page.getByRole("heading", { name: /^free$/i })).toHaveCount(0);
    await expect(page.getByText(/₹\s*0\b/)).toHaveCount(0);
  });

  test("pricing links to the counter-billing comparison, which is public", async ({ page }) => {
    await page.goto("/pricing");
    await page.getByRole("link", { name: /compares with a POS machine/i }).click();
    await expect(page).toHaveURL(/\/compare\/counter-billing$/);
    await expect(page.getByRole("heading", { level: 1, name: /billing for a shop counter, compared/i })).toBeVisible();
    const table = page.getByRole("table");
    await expect(table.getByRole("columnheader", { name: new RegExp(BRAND_NAME) })).toBeVisible();
    await expect(table.getByRole("row", { name: /^Price/ })).toContainText("₹649 a month");
    // Rule 3 of lib/compare-counter-billing.ts: the page says where the others win.
    await expect(page.getByRole("heading", { name: /choose another option if/i })).toBeVisible();
    await expect(page.getByRole("main").getByRole("link", { name: /start 30 days free/i })).toHaveAttribute("href", "/sign-up");
  });

  test("pricing shows whole-rupee prices, all exclusive of GST", async ({ page }) => {
    await page.goto("/pricing");
    await expect(page.getByText("₹649/mo + GST", { exact: true })).toBeVisible();
    await expect(page.getByText(/₹\s*299\.00/)).toHaveCount(0);
    await expect(page.getByText(/exclude 18% GST/i)).toBeVisible();
    await expect(page.getByText(/Save ₹1,298, about ₹541 a month/)).toBeVisible();
    const compare = page.getByRole("table");
    await expect(compare.getByRole("row", { name: /^Orders a month/ })).toContainText("Unlimited");
    await expect(compare.getByRole("row", { name: /^Counter billing by voice/ })).toContainText("No");
  });

  test("landing teaser offers the same trial and prices", async ({ page }) => {
    await page.goto("/");
    const teaser = page.getByRole("region", { name: /simple plans/i });
    await expect(teaser).toContainText("30 days free");
    for (const amount of ["₹599", "₹649", "₹1,149"]) await expect(teaser).toContainText(amount);
    await expect(teaser).toContainText("Best value");
    await expect(teaser).toContainText("2 months free");
    // The trial is on Starter and ends with nothing charged; each card has its yearly price.
    await expect(teaser).toContainText("Nothing is charged when it ends");
    await expect(teaser).toContainText("₹6,490/yr + GST");
  });

  test("landing page answers seller questions, and the mockup says its stores are examples", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByText("Example stores, to show what buyers see")).toBeVisible();
    const proof = page.getByRole("region", { name: /sellers already using it/i });
    await expect(proof.getByRole("link", { name: /see their store: house of kaara/i })).toHaveAttribute(
      "href",
      "/s/house-of-kaara",
    );
    const faq = page.getByRole("region", { name: /questions sellers ask/i });
    const question = faq.getByText("What happens when the trial ends?");
    await question.click();
    await expect(faq.getByText(/Nothing is charged, because there is no card on file/)).toBeVisible();
  });

  for (const path of ["/legal/privacy", "/legal/terms", "/legal/refund", "/legal/dpdp-rights", "/contact"]) {
    test(`${path} is public (no sign-in redirect)`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    });
  }

  test("the DPDP page names the Grievance Officer and how fast it answers", async ({ page }) => {
    await page.goto("/legal/dpdp-rights");
    const heading = page.getByRole("heading", { level: 2, name: "Grievance Officer" });
    await expect(heading).toHaveAttribute("id", "grievance-officer");
    // The block under the heading, not the site footer's email link.
    await expect(page.locator('#grievance-officer ~ p a[href^="mailto:"]').first()).toHaveAttribute(
      "href",
      "mailto:hello@awaazdo.store?subject=Data%20request",
    );
    await expect(page.getByText(/within 72 hours and answer it within 30 days/)).toBeVisible();
    // The Privacy Policy points people there.
    await page.goto("/legal/privacy");
    await expect(page.locator('a[href="/legal/dpdp-rights#grievance-officer"]').first()).toBeVisible();
  });

  test("the DPDP page explains nominees and the Data Protection Board", async ({ page }) => {
    await page.goto("/legal/dpdp-rights");
    await expect(page.getByRole("heading", { level: 2, name: "Name a nominee" })).toHaveAttribute("id", "nominate");
    await expect(page.getByText(/A nominee can.t sign in as you, run your store/)).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: "Complaining to the Data Protection Board" }),
    ).toHaveAttribute("id", "board");
    await expect(page.getByText(/bring the complaint to us first/)).toBeVisible();
    // The Privacy Policy points to both.
    await page.goto("/legal/privacy");
    await expect(page.locator('a[href="/legal/dpdp-rights#nominate"]')).toBeVisible();
    await expect(page.locator('a[href="/legal/dpdp-rights#board"]')).toBeVisible();
  });

  test("the Privacy Policy says what happens after a data breach", async ({ page }) => {
    await page.goto("/legal/privacy");
    const heading = page.getByRole("heading", { level: 2, name: "If there is a data breach" });
    await expect(heading).toHaveAttribute("id", "breach");
    await expect(page.getByText(/Data Protection Board of India and to CERT-In/)).toBeVisible();
    await expect(page.getByText(/we tell that store straight away and help it tell its buyers/)).toBeVisible();
  });

  test("the Privacy Policy names each processor's country", async ({ page }) => {
    await page.goto("/legal/privacy");
    const heading = page.getByRole("heading", { level: 2, name: "Data processors and where they are" });
    await expect(heading).toHaveAttribute("id", "processors");
    await expect(page.getByText(/^Neon \(the database .*\): United States\.$/)).toBeVisible();
    await expect(page.getByText(/^Upstash Redis \(rate limits and background jobs\): India \(Mumbai\)\.$/)).toBeVisible();
    await expect(page.getByText(/^Sarvam \(speech-to-text; .*\): India\.$/)).toBeVisible();
    await expect(page.getByText(/^Cloudflare Turnstile \(a bot check .*\): United States, /)).toBeVisible();
  });

  test("the Privacy Policy and Terms say accounts are for adults", async ({ page }) => {
    await page.goto("/legal/privacy");
    const heading = page.getByRole("heading", { level: 2, name: "Children" });
    await expect(heading).toHaveAttribute("id", "children");
    await expect(page.getByText(/you must be 18 or older to sign up or run a store/)).toBeVisible();
    await expect(page.getByText(/Buyers under 18 should have a parent or guardian place the order/)).toBeVisible();
    await page.goto("/legal/terms");
    await expect(page.getByText(/You must be 18 or older to create an account or run a store/)).toBeVisible();
  });

  test("the Privacy Policy says what sellers agree to, and there is no cookie banner", async ({ page }) => {
    await page.goto("/legal/privacy");
    const heading = page.getByRole("heading", { level: 2, name: "What sellers agree to" });
    await expect(heading).toHaveAttribute("id", "consent");
    await expect(page.getByText(/you agree to two things, each with its own tick/)).toBeVisible();
    await expect(page.getByText(/You can withdraw your agreement as easily as you gave it/)).toBeVisible();
    await expect(page.getByText(/We use no advertising, tracking or analytics/)).toBeVisible();
    // Only cookies the service needs, so nothing asks a first-time visitor to choose.
    await expect(page.getByRole("region", { name: "Cookie consent" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Decline optional" })).toHaveCount(0);
  });

  test("contact page shows how to reach us and sends the form", async ({ page }) => {
    // The real route emails our inbox: answer it here so the test sends nothing.
    let posted: Record<string, string> | null = null;
    await page.route("**/api/contact", async (route) => {
      posted = route.request().postDataJSON();
      await route.fulfill({ status: 201, json: { data: { sent: true } } });
    });
    await page.goto("/");
    // Footer: WhatsApp to the support number, the product email and Instagram.
    const footer = page.getByRole("contentinfo");
    await expect(footer.getByRole("link", { name: "WhatsApp us" })).toHaveAttribute(
      "href",
      /^https:\/\/wa\.me\/918555960837\?text=/,
    );
    await expect(footer.getByRole("link", { name: "hello@awaazdo.store" })).toHaveAttribute(
      "href",
      "mailto:hello@awaazdo.store",
    );
    await expect(footer.getByRole("link", { name: /instagram/i })).toHaveAttribute(
      "href",
      "https://www.instagram.com/awaazdo.store/",
    );
    // Organization data names the same channels for search engines.
    const ld = JSON.parse((await page.locator('script[type="application/ld+json"]').first().textContent()) ?? "{}");
    expect(ld.sameAs).toContain("https://www.instagram.com/awaazdo.store/");

    await footer.getByRole("link", { name: "Contact us" }).click();
    await expect(page).toHaveURL(/\/contact$/);
    const main = page.getByRole("main");
    await expect(main.getByRole("link", { name: "Call +91 85559 60837" })).toHaveAttribute("href", "tel:+918555960837");
    await expect(main.getByRole("link", { name: "WhatsApp +91 85559 60837" })).toHaveAttribute(
      "href",
      /^https:\/\/wa\.me\/918555960837\?text=/,
    );
    await expect(main.getByRole("link", { name: /instagram/i })).toHaveAttribute(
      "href",
      "https://www.instagram.com/awaazdo.store/",
    );
    await expect(page.getByText("Hyderabad, Telangana 500084")).toBeVisible();

    await page.getByLabel("Your name", { exact: true }).fill("E2E Buyer");
    await page.getByLabel("Email", { exact: true }).fill("e2e@example.test");
    await page.getByLabel("Message", { exact: true }).fill("Does the Lite plan include pre-orders?");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByRole("status")).toContainText("we've got your message");
    expect(posted).toMatchObject({ name: "E2E Buyer", email: "e2e@example.test", website: "" });
  });

  test("sign-in form renders email + password + submit", async ({ page }) => {
    await page.goto("/sign-in");
    await expect(page.getByLabel(/email/i)).toBeVisible();
    await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /sign in/i })).toBeVisible();
  });

  test("sign-up form renders required fields", async ({ page }) => {
    await page.goto("/sign-up");
    await expect(page.getByLabel(/email/i)).toBeVisible();
    // Exact: the show/hide toggle is labelled "Show password".
    await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  });
});

test.describe("auth-protected surfaces redirect to sign-in", () => {
  for (const path of [
    "/menu",
    "/pos",
    "/transactions",
    "/analytics",
    "/settings",
    "/settings/billing",
    "/help",
    "/onboarding",
    "/orders",
    "/drops",
    "/store",
    "/home",
    "/admin/metrics",
  ]) {
    test(`${path} → /sign-in when unauthenticated`, async ({ page }) => {
      const resp = await page.goto(path);
      expect(resp?.status(), `${path} should reach a 200-ish final page`).toBeLessThan(400);
      await expect(page).toHaveURL(/\/sign-in/);
    });
  }
});

test.describe("protected API routes refuse unauthenticated", () => {
  for (const path of [
    "/api/menu",
    "/api/vendor",
    "/api/ai/parse-order",
    "/api/ai/transcribe",
    "/api/razorpay/create-subscription",
    "/api/transactions",
    "/api/transactions/export",
    "/api/receipts/send",
    "/api/receipts/message",
  ]) {
    test(`${path} returns redirect or 401/403`, async ({ request }) => {
      const r = await request.get(path, { maxRedirects: 0, failOnStatusCode: false });
      // 405 = route exists but method not allowed (e.g. POST-only). 429 = rate limit under load.
      expect([301, 302, 307, 401, 403, 405, 429]).toContain(r.status());
    });
  }
});

test.describe("canonicals and structured data", () => {
  for (const path of ["/", "/pricing", "/contact", "/compare/counter-billing"]) {
    test(`${path} has its own absolute canonical`, async ({ request }) => {
      const html = await (await request.get(path)).text();
      expect(canonicalHref(html)).toMatch(new RegExp(`^https?://[^/]+${path === "/" ? "/?" : path}$`));
    });
  }

  test("/pricing carries SoftwareApplication JSON-LD with one offer per plan card, same prices", async ({ page }) => {
    await page.goto("/pricing");
    const app = jsonLdOfType(await page.content(), "SoftwareApplication");
    expect(app).toMatchObject({
      name: BRAND_NAME,
      applicationCategory: "BusinessApplication",
      operatingSystem: "Web",
    });
    const offers = app.offers as { name: string; price: number; priceCurrency: string }[];
    const cards = page.getByRole("heading", { level: 2 });
    for (const offer of offers) {
      expect(offer.priceCurrency).toBe("INR");
      const card = page.locator("section").filter({ has: cards.filter({ hasText: new RegExp(`^${offer.name}$`) }) });
      await expect(card).toHaveCount(1);
      await expect(card).toContainText(`₹${offer.price.toLocaleString("en-IN")}/mo + GST`);
    }
    expect(offers.map((o) => o.name)).toEqual(["Lite", "Starter", "Pro"]);
  });
});

/**
 * A URL that matches no page is a real 404, signed in or out, never a redirect to /sign-in: a
 * crawler following a dead link would otherwise index it as a sign-in page. Only the sections of
 * the signed-in app redirect (`SIGNED_IN_SECTIONS` in lib/auth.config.ts).
 */
test.describe("unknown paths are a real 404", () => {
  for (const path of ["/nonexistent-page-xyz", "/llms.txt", "/admin-old", "/v"]) {
    test(`${path} → 404 when signed out, no redirect`, async ({ request }) => {
      const res = await request.get(path, { maxRedirects: 0, failOnStatusCode: false });
      expect(res.status()).toBe(404);
      expect(res.headers()["location"]).toBeUndefined();
    });
  }

  test("an unknown path is 404 for a signed-in seller too, and their pages still open", async ({ page, request }) => {
    await createVendorSession(page, request, "notfound", "/menu");
    const missing = await page.goto("/nonexistent-page-xyz");
    expect(missing?.status()).toBe(404);
    await expect(page).toHaveURL(/\/nonexistent-page-xyz$/);
    const pos = await page.goto("/pos");
    expect(pos?.status()).toBe(200);
    await expect(page).toHaveURL(/\/pos$/);
  });
});

/**
 * robots.txt and sitemap.xml (lib/robots.ts, lib/sitemap.ts): crawlers have no session, so both
 * must answer 200 to a signed-out request, never the sign-in redirect. Neither may set a cookie:
 * they sit outside the auth middleware, and Vercel's CDN never caches a response that sets one.
 * The store case writes real rows — run against a throwaway Postgres only (see CLAUDE.md).
 */
test.describe("search engine files", () => {
  test("robots.txt is public and points at the sitemap", async ({ request }) => {
    const res = await request.get("/robots.txt", { maxRedirects: 0 });
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("text/plain");
    expect(res.headers()["set-cookie"]).toBeUndefined();
    const body = await res.text();
    expect(body).toMatch(/^Sitemap: https?:\/\/[^\s]+\/sitemap\.xml$/m);
    expect(body).toContain("Disallow: /r/");
    expect(body).toContain("Disallow: /api/");
    expect(body).not.toContain("Disallow: /c/");
  });

  test("sitemap.xml lists our pages and a published store with its items, not an unpublished one", async ({
    page,
    request,
    browser,
  }) => {
    test.setTimeout(120_000);
    const suffix = Math.random().toString(36).slice(2, 7);

    // A published store with one item on sale.
    await createVendorSession(page, request, "sitemap", "/menu");
    const item = await createMenuItem(page, { name: `Sitemap Samosa ${suffix}`, priceInRupees: 20 });
    const pub = await page.request.patch("/api/vendor", {
      data: { publishStorefront: true },
      headers: { "Content-Type": "application/json" },
    });
    expect(pub.ok()).toBe(true);
    const published = ((await (await page.request.get("/api/vendor")).json()) as { vendor: { slug: string } }).vendor
      .slug;

    // A store that never published, with an item too.
    const ctx = await browser.newContext(CONTEXT_OPTIONS);
    let hidden: string;
    try {
      const other = await ctx.newPage();
      await createVendorSession(other, ctx.request, "sitemaphidden", "/menu");
      await createMenuItem(other, { name: `Hidden Chai ${suffix}`, priceInRupees: 15 });
      hidden = ((await (await other.request.get("/api/vendor")).json()) as { vendor: { slug: string } }).vendor.slug;
    } finally {
      await ctx.close();
    }

    const res = await request.get("/sitemap.xml", { maxRedirects: 0 });
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("application/xml");
    expect(res.headers()["cache-control"]).toContain("s-maxage=21600");
    expect(res.headers()["set-cookie"]).toBeUndefined();
    const xml = await res.text();
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toMatch(/<loc>https?:\/\/[^<]+\/pricing<\/loc>/);
    expect(xml).toContain(`/s/${published}</loc>`);
    expect(xml).toContain(`/s/${published}/p/${item.id}</loc>`);
    expect(xml).not.toContain(`/s/${hidden}<`);
    expect(xml).not.toContain("/survey<");
    // Every URL carries a lastmod.
    const urls = xml.match(/<url>[\s\S]*?<\/url>/g) ?? [];
    expect(urls.length).toBeGreaterThan(7);
    for (const u of urls) expect(u).toMatch(/<lastmod>\d{4}-\d{2}-\d{2}T[^<]+<\/lastmod>/);
  });
});
