import { expect, test } from "@playwright/test";

import { Director } from "../kit/director";
import { quietPhone } from "../seed/session";

/**
 * O1 · Make a demo store from /offer (docs/TRY_STORE.md).
 *
 * A home cook lands on /offer, taps the one button, describes her kitchen in a line
 * on /try and gets her own demo store, then sees the bar that lets her edit, share
 * or keep it. Everything is real (the /try form, POST /api/try-store with a live
 * model call, the store page) except Cloudflare Turnstile's browser script, which is
 * replaced by a stub that hands over Cloudflare's documented dummy token. The server
 * must run with Cloudflare's always-pass test secret, TRY_STORE_ENABLED=1, a real
 * ANTHROPIC_API_KEY, DEMO_OWNER_EMAIL (any address: the demo store's internal owner),
 * and NEXT_PUBLIC_TURNSTILE_SITE_KEY set at build time (Cloudflare's test keys:
 * site 1x00000000000000000000AA, secret 1x0000000000000000000000000000000AA).
 *
 * Writes real rows: throwaway Postgres only (the global setup enforces it). Each take
 * makes a new store with a random link, so nothing needs removing first.
 *
 * Same host mapping and guards as A1: http://awaazdo.store resolves to BASE_URL in this
 * browser only, the first page must come from loopback on BASE_URL's port, and every
 * other https request is aborted. The server must run with AUTH_URL=http://awaazdo.store.
 */

const SHOWN_HOST = "awaazdo.store";
const ORIGIN = `http://${SHOWN_HOST}`;
const LOCAL = new URL(process.env.BASE_URL ?? "http://localhost:3100");
const LOCAL_PORT = Number(LOCAL.port || 80);
const SCALE = Number(process.env.DEMO_SCALE ?? "2.5");
test.use({
  launchOptions: {
    args: [
      `--force-device-scale-factor=${SCALE}`,
      `--host-resolver-rules=MAP ${SHOWN_HOST}:80 127.0.0.1:${LOCAL_PORT}`,
      `--unsafely-treat-insecure-origin-as-secure=${ORIGIN}`,
    ],
  },
});

const DESCRIPTION = "Weekend biryani and desserts from my home kitchen in Bengaluru. Chicken biryani ₹250. Orders close Friday.";

/** Cloudflare's dummy token: the always-pass test secret accepts it. */
const TURNSTILE_STUB = `window.turnstile = {
  render: function (el, opts) { setTimeout(function () { opts.callback("XXXX.DUMMY.TOKEN.XXXX"); }, 300); return "demo"; },
  reset: function () {},
  remove: function () {}
};`;

test("O1 offer page to a demo store", async ({ page }) => {
  await quietPhone(page);
  // Later routes win: the stub first, every other https request aborted.
  await page.route("https://**/*", (route) => route.abort());
  await page.route("https://challenges.cloudflare.com/turnstile/v0/api.js*", (route) =>
    route.fulfill({ status: 200, contentType: "text/javascript", body: TURNSTILE_STUB }),
  );
  await Director.prepare(page);

  const first = await page.goto(`${ORIGIN}/offer`);
  const server = await first?.serverAddr();
  if (!server || !["127.0.0.1", "::1"].includes(server.ipAddress) || server.port !== LOCAL_PORT) {
    throw new Error(`${ORIGIN} did not reach the local server (got ${JSON.stringify(server)}); stopping before any write.`);
  }
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  const d = new Director(page, test.info(), {
    scene: "o1-try-demo-store",
    title: "See your store in a minute",
    accent: "#bd4f00",
    lang: "en",
  });

  // ── /offer ──
  await d.start();
  await d.say("Selling from home on Instagram or WhatsApp?");
  await d.say("See your own online store in about a minute. It's free.", { wait: 1800 });
  await d.tap(page.getByRole("link", { name: "Make my demo store" }).first(), { after: 0 });

  // ── /try ──
  await expect(page.getByRole("heading", { name: "See your store in about a minute" })).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState("networkidle");
  await d.say("First, pick what you sell.", { wait: 900 });
  await d.tap(page.getByRole("radio", { name: "Home kitchen" }), { after: 300 });
  await d.say("Then tell us about your business in one line.", { wait: 700 });
  await d.type(page.getByLabel("Tell us about your business"), DESCRIPTION, { delay: 38 });
  await d.say("What you make, a price, your area, and when orders close.");

  const make = page.getByRole("button", { name: "Make my store" });
  await expect(make).toBeEnabled({ timeout: 15_000 });
  await d.tap(make, { after: 0 });

  // ── Making it: one real request, about ten seconds ──
  const progress = page.getByRole("list", { name: "Making your store" });
  await expect(progress).toBeVisible();
  await d.reveal(progress);
  await d.say("That's all. We build the store for you.");
  await d.say("Your items, a pre-order with a cut-off, and UPI payment.", { wait: 0 });
  await page.waitForURL(/\/s\/[^/]+$/, { timeout: 60_000 });

  // ── The store ──
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState("networkidle");
  await d.say("Here it is. Your own store, with your name and your dishes.", { wait: 1200 });
  await d.pan(420, 1800);
  await d.beat(800);
  await d.pan(380, 1600);
  await d.say("Buyers pre-order before the cut-off, and pay you by UPI.");
  await d.pan(-2000, 1600);

  const bar = page.getByRole("region", { name: "Your demo store" });
  await expect(bar).toBeVisible();
  await d.reveal(bar);
  await d.say("Change the name and prices to yours, and share it on WhatsApp.");
  const keep = bar.getByRole("link", { name: "Keep this store" });
  await d.say("Like it? Keep it.", { wait: 600 });
  await d.tap(keep, { after: 0 });

  // ── Keep ──
  await expect(page.getByRole("heading", { name: /^Keep / })).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState("networkidle");
  await d.say("It becomes your real store, with thirty days free.");
  await d.say("Start at awaazdo.store/offer", { spoken: "Start at awaazdo store slash offer." });
  await d.stop();
});
