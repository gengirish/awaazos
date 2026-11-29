import { expect, test } from "@playwright/test";

import { normaliseStoreHandle } from "@/lib/store-handle";

import { Director } from "../kit/director";
import { THEME_HEX } from "../seed/kitchen";
import { forgetEarlierTake } from "../seed/retake";
import { quietPhone } from "../seed/session";
import { fakeSpeech, newDish, stubParseMenu } from "../stubs/voice";

/**
 * A1 + A2 · Create your store (docs/DEMO_VIDEOS_PLAN.md, section A).
 *
 * A home cook with no account signs up, claims a store link, goes through the
 * seven setup steps (dishes said aloud) and publishes, then opens the store as a
 * buyer sees it. Only speech and parse-menu are stubbed (demo/stubs/voice.ts);
 * sign-up, every setup step and Publish are the real routes.
 *
 * Writes real rows: throwaway Postgres only (the global setup enforces it).
 * The email and store link are fixed so every take looks the same, so an earlier
 * take's account is removed first (demo/seed/retake.ts, localhost only).
 *
 * The store link is on screen (sign-up, the last screen), so the camera browser
 * opens the local server under the real site name: Chrome's own resolver maps
 * http://awaazdo.store to BASE_URL, in this browser only. Two guards keep every
 * write local: the first page must come from loopback on BASE_URL's port, and
 * every https request is aborted (the local server is http; the real site is
 * https only, so an unmapped name could never reach it with a write).
 * The server must run with AUTH_URL=http://awaazdo.store so sign-in stays on it.
 */

const OWNER = { name: "Asha Kulkarni", email: "asha@example.com", password: "Rasoi_demo_Pass9!" };
const STORE_NAME = "Asha Ki Rasoi";
const SLUG = normaliseStoreHandle(STORE_NAME);
const SPOKEN = "Puran poli 60, kothimbir vadi 80, aur sabudana khichdi 70";
const NEXT = { name: "Next", exact: true } as const;

const SHOWN_HOST = "awaazdo.store";
const ORIGIN = `http://${SHOWN_HOST}`;
const LOCAL = new URL(process.env.BASE_URL ?? "http://localhost:3100");
const LOCAL_PORT = Number(LOCAL.port || 80);
// Same scale flag as playwright.demo.config.ts: launchOptions here replaces the project's.
const SCALE = Number(process.env.DEMO_SCALE ?? "2.5");
test.use({
  launchOptions: {
    args: [
      `--force-device-scale-factor=${SCALE}`,
      `--host-resolver-rules=MAP ${SHOWN_HOST}:80 127.0.0.1:${LOCAL_PORT}`,
      // The CSP says upgrade-insecure-requests; on an http origin that is not localhost it would
      // turn every script into an https request (aborted below). A trusted origin is not upgraded.
      `--unsafely-treat-insecure-origin-as-secure=${ORIGIN}`,
    ],
  },
});

test("A1 create a store, from sign-up to a live store", async ({ page }) => {
  await forgetEarlierTake({ email: OWNER.email, slug: SLUG });

  await quietPhone(page, SLUG);
  await fakeSpeech(page, SPOKEN, { listenMs: 3000 });
  await stubParseMenu(page, {
    items: [
      newDish("Puran Poli", 60, "Sweets", "🥞"),
      newDish("Kothimbir Vadi", 80, "Snacks", "🥟"),
      newDish("Sabudana Khichdi", 70, "Meals", "🍲"),
    ],
    warnings: [],
    unparsed: [],
    model: "haiku",
  });
  await page.route("https://**/*", (route) => route.abort());
  await Director.prepare(page);
  const first = await page.goto(`${ORIGIN}/sign-up`);
  const server = await first?.serverAddr();
  if (!server || !["127.0.0.1", "::1"].includes(server.ipAddress) || server.port !== LOCAL_PORT) {
    throw new Error(`${ORIGIN} did not reach the local server (got ${JSON.stringify(server)}); stopping before any write.`);
  }
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { name: "Create your store" })).toBeVisible();

  const d = new Director(page, test.info(), {
    scene: "a1-create-a-store",
    title: "Create your store",
    accent: THEME_HEX.orange!,
    lang: "en",
  });

  // ── Sign up ──
  await d.start();
  await d.say("Sell from Instagram? Make your own store in a few minutes.", { wait: 900 });
  await d.type(page.getByLabel("Your name"), OWNER.name, { delay: 45 });
  await d.type(page.getByLabel("Email"), OWNER.email, { delay: 40 });
  await d.type(page.getByLabel("Password", { exact: true }), OWNER.password, { delay: 35 });

  await d.say("Give your store a name. Your store link is made from it.", { wait: 300 });
  await d.type(page.getByLabel("Store name"), STORE_NAME, { delay: 80 });
  const hint = page.locator("#storeHandle-hint");
  await expect(hint).toHaveText(/^Available\./, { timeout: 15_000 });
  await d.reveal(hint);
  await expect(page.getByLabel("Store link")).toHaveValue(SLUG);
  await d.say("This link goes in your Instagram bio.");

  await d.tap(page.getByRole("combobox", { name: "What do you sell?" }), { after: 600 });
  await d.tap(page.getByRole("option", { name: "Home kitchen" }), { after: 500 });
  await d.tap(page.getByRole("checkbox", { name: /I agree to the/ }), { after: 300 });
  const start = page.getByRole("button", { name: /^Start .* free$/ });
  await d.say("Try it free for 30 days. No card needed.", { wait: 600 });
  await d.tap(start, { after: 0 });

  // ── Setup, step 1: Your store ──
  await expect(page.getByRole("heading", { name: "Your store", exact: true })).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState("networkidle");
  await d.say("Now seven quick steps. First, where you cook from.", { wait: 600 });
  await d.type(page.getByLabel("City"), "Pune", { delay: 70 });
  await d.type(page.getByLabel("State"), "Maharashtra", { delay: 55 });
  await d.tap(page.getByRole("button", NEXT), { after: 0 });

  // ── Step 2: Getting paid ──
  await expect(page.getByRole("heading", { name: "Getting paid" })).toBeVisible();
  await d.say("Add your UPI ID. Buyers pay straight to you.", { wait: 500 });
  await d.type(page.getByLabel("UPI ID", { exact: true }), "ashakirasoi@okaxis", { delay: 55 });
  const qr = page.getByRole("img", { name: "UPI QR preview" });
  await d.reveal(qr);
  await d.say("Here is the QR your buyers will scan.");
  await d.tap(page.getByRole("button", NEXT), { after: 0 });

  // ── Step 3: What you sell, said aloud ──
  await expect(page.getByRole("heading", { name: "What you sell" })).toBeVisible();
  await d.say("Next, your dishes. Type them, or just say them.", { wait: 500 });
  await d.tap(page.getByRole("button", { name: "Speak your whole menu" }), { after: 600 });
  const panel = page.getByRole("region", { name: "Add dishes by voice" });
  await d.tap(panel.getByRole("button", { name: "Speak your dishes" }), { after: 0 });
  await d.say(`"${SPOKEN}."`, { wait: 600 });
  const heard = panel.getByRole("heading", { name: "Check your dishes" });
  await expect(heard).toBeVisible({ timeout: 20_000 });
  await d.reveal(heard);
  await d.say("Every dish comes back with its price, ready to check.");
  await d.tap(panel.getByRole("button", { name: /^Add 3/ }), { after: 0 });
  const saved = page.getByText("Saved to your menu");
  await expect(saved).toBeVisible({ timeout: 20_000 });
  await d.reveal(saved);
  await d.say("Saved to your menu. Photos can come later.", { wait: 700 });
  await d.tap(page.getByRole("button", NEXT), { after: 0 });

  // ── Step 4: How you take orders ──
  await expect(page.getByRole("heading", { name: "How you take orders" })).toBeVisible();
  await d.say("Take pre-orders with a cut-off, orders from your menu, or both.", { wait: 700 });
  await d.tap(page.getByRole("radio", { name: /^Both/ }), { after: 500 });
  await d.tap(page.getByRole("button", NEXT), { after: 0 });

  // ── Step 5: Pickup or delivery ──
  await expect(page.getByRole("heading", { name: "Pickup or delivery" })).toBeVisible();
  await d.say("Pickup, delivery, or both. Set your delivery fee.", { wait: 600 });
  await d.tap(page.getByRole("radio", { name: /^Both/ }), { after: 400 });
  await d.type(page.getByLabel("Delivery fee (₹)"), "30", { delay: 120 });
  await d.tap(page.getByRole("button", NEXT), { after: 0 });

  // ── Step 6: Contact and alerts ──
  await expect(page.getByRole("heading", { name: "Contact and alerts" })).toBeVisible();
  await d.say("Add your Instagram, so buyers can find you.", { wait: 500 });
  await d.type(page.getByLabel("Instagram username (optional)"), "ashakirasoi", { delay: 60 });
  await d.tap(page.getByRole("button", NEXT), { after: 0 });

  // ── Step 7: Check and publish ──
  await expect(page.getByRole("heading", { name: "Check and publish" })).toBeVisible();
  await d.say("Check every answer on one page. Change any of them here.", { wait: 400 });
  await d.pan(260, 1400);
  await d.beat(600);
  const publish = page.getByRole("button", { name: "Publish my store" });
  await d.reveal(publish);
  await d.say("Happy? Publish.", { wait: 300 });
  await d.tap(publish, { after: 0 });

  // ── Live ──
  const live = page.getByRole("heading", { name: "Your store is live" });
  await expect(live).toBeVisible({ timeout: 30_000 });
  await d.say("Your store is live. Copy the link into your Instagram bio.", { wait: 600 });
  await d.reveal(page.getByRole("button", { name: "Copy link" }));
  await d.beat(1200);

  // Signed out, so the store shows what a buyer gets (no Dashboard button).
  await page.context().clearCookies();
  await page.goto(`${ORIGIN}/s/${SLUG}`);
  await expect(page.getByRole("heading", { name: STORE_NAME, level: 1 })).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState("networkidle");
  // Hold on the store's own header first, then pan down to its first dish.
  await d.say("And this is what your buyers see.");
  await d.reveal(page.getByText("Sabudana Khichdi", { exact: true }).first());
  await d.say("Your dishes, ready to order. Paid straight to your UPI.");
  await d.stop();
});
