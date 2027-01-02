import { expect, test, type Browser, type Page } from "@playwright/test";

import { CONTEXT_OPTIONS, createMenuItem, createVendorSession, openStoreForMenuOrders } from "./helpers/vendor";

/**
 * "Order by voice" on the store page (lib/buyer-voice.ts): a guest says what they want, checks
 * it and adds it to the cart. The recogniser is faked; the store and the order are real.
 *
 * Writes real rows (vendors, orders): throwaway Postgres only (CLAUDE.md).
 */

type Fakes = { __mic: { hear: (text: string) => void; fail: (code: string) => void; lang: string } | null };

/** A recogniser that waits for the test to speak, then ends by itself like a real one. */
async function fakeMic(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Fakes & Record<string, unknown>;
    w.__mic = null;
    class FakeRecognition {
      lang = "";
      onresult: ((ev: unknown) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onend: ((ev: unknown) => void) | null = null;
      start() {
        w.__mic = this;
      }
      hear(text: string) {
        this.onresult?.({ results: [Object.assign([{ transcript: text, confidence: 0.9 }], { isFinal: true })], resultIndex: 0 });
        this.stop();
      }
      fail(error: string) {
        this.onerror?.({ error });
        this.stop();
      }
      stop() {
        if (w.__mic === this) w.__mic = null;
        this.onend?.(new Event("end"));
      }
      abort() {
        this.stop();
      }
    }
    w.SpeechRecognition = FakeRecognition;
    w.webkitSpeechRecognition = FakeRecognition;
  });
}

async function say(page: Page, text: string) {
  await page.getByRole("button", { name: /^(start speaking|say more)$/i }).click();
  await page.waitForFunction(() => (window as unknown as Fakes).__mic !== null);
  await page.evaluate((t) => (window as unknown as Fakes).__mic!.hear(t), text);
}

async function guest(browser: Browser, slug: string, options: { mic?: boolean; userAgent?: string } = {}) {
  const ctx = await browser.newContext({ ...CONTEXT_OPTIONS, ...(options.userAgent ? { userAgent: options.userAgent } : {}) });
  const page = await ctx.newPage();
  if (options.mic !== false) await fakeMic(page);
  // Nothing the buyer says may leave the page.
  const posts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST") posts.push(new URL(r.url()).pathname);
  });
  await page.goto(`/s/${slug}`);
  return { ctx, page, posts };
}

test.describe("order by voice on the store page", () => {
  test("a guest speaks, picks between similar items, adds to the cart and orders", async ({ page, request, browser }) => {
    test.setTimeout(180_000);
    await createVendorSession(page, request, "voicestore", "/menu");
    await createMenuItem(page, { name: "Samosa", priceInRupees: 20, category: "Snacks" });
    await createMenuItem(page, { name: "Ragi Laddu", priceInRupees: 30, category: "Sweets" });
    await createMenuItem(page, { name: "Besan Laddu", priceInRupees: 25, category: "Sweets" });
    const { slug } = await openStoreForMenuOrders(page);

    const { ctx, page: buyer, posts } = await guest(browser, slug);
    try {
      const mic = buyer.getByRole("button", { name: "Order by voice" });
      await mic.click();
      const sheet = buyer.getByRole("dialog", { name: "Order by voice" });
      await expect(sheet).toBeVisible();

      await say(buyer, "do samosa aur teen laddu aur ek jalebi");
      await expect(sheet.getByText("Heard “do samosa aur teen laddu aur ek jalebi”")).toBeVisible();
      await expect(sheet.getByText("“ek jalebi”")).toBeVisible();
      const heard = sheet.getByRole("list", { name: "What we heard" });
      await expect(heard.getByRole("listitem")).toHaveCount(2);

      // Two laddus fit: neither is picked for the buyer, and only the samosas can be added yet.
      await expect(sheet.getByText("1 item still needs a choice.")).toBeVisible();
      await expect(sheet.getByRole("button", { name: "Add 2 items to cart" })).toBeEnabled();
      await sheet.getByRole("radio", { name: "Besan Laddu" }).check();

      // Hindi words add to the same list.
      await sheet.getByRole("radio", { name: "हिन्दी" }).check();
      await say(buyer, "एक रागी लड्डू");
      await expect(heard.getByRole("listitem")).toHaveCount(3);
      await heard.getByRole("button", { name: "Remove one Samosa" }).click();

      // Nothing is in the cart before the tap.
      await expect(buyer.getByRole("button", { name: "Checkout", includeHidden: true })).toHaveCount(0);
      await sheet.getByRole("button", { name: "Add 5 items to cart" }).click();
      await expect(sheet).toBeHidden();
      await expect(buyer.getByRole("group", { name: "Besan Laddu quantity" })).toContainText("3");
      expect(posts.filter((p) => p.startsWith("/api/"))).toEqual([]);

      await buyer.getByRole("button", { name: "Checkout" }).click();
      // 1 × 20 + 3 × 25 + 1 × 30
      await expect(buyer.getByRole("dialog", { name: "Checkout" }).getByRole("button", { name: /place order.*₹125\.00/i })).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test("says what went wrong, and shows no mic where it can't work", async ({ page, request, browser }) => {
    test.setTimeout(180_000);
    await createVendorSession(page, request, "voicestoreoff", "/menu");
    await createMenuItem(page, { name: "Samosa", priceInRupees: 20, category: "Snacks" });
    await createMenuItem(page, { name: "Masala Dosa", priceInRupees: 60, category: "Snacks" });
    await createMenuItem(page, { name: "Plain Dosa", priceInRupees: 50, category: "Snacks" });
    const { slug } = await openStoreForMenuOrders(page);

    const a = await guest(browser, slug);
    try {
      await a.page.getByRole("button", { name: "Order by voice" }).click();
      const sheet = a.page.getByRole("dialog", { name: "Order by voice" });
      await sheet.getByRole("button", { name: "Start speaking" }).click();
      await a.page.evaluate(() => (window as unknown as Fakes).__mic!.fail("not-allowed"));
      await expect(sheet.getByRole("alert")).toContainText("microphone is blocked");
      await say(a.page, "biryani");
      await expect(sheet.getByRole("alert")).toContainText("couldn't match");
      await expect(sheet.getByRole("button", { name: /to cart/ })).toHaveCount(0);

      // Adding what is settled keeps the sheet open for what still needs a choice.
      await say(a.page, "ek samosa aur ek dosa");
      await sheet.getByRole("button", { name: "Add 1 item to cart" }).click();
      const heard = sheet.getByRole("list", { name: "What we heard" });
      await expect(heard.getByRole("listitem")).toHaveCount(1);
      await expect(sheet.getByRole("button", { name: "Add to cart" })).toBeDisabled();
      await sheet.getByRole("radio", { name: "Plain Dosa" }).check();
      await expect(sheet.getByRole("button", { name: "Add 1 item to cart" })).toBeEnabled();

      // Closing the sheet turns the mic off.
      await sheet.getByRole("button", { name: "Say more" }).click();
      await a.page.keyboard.press("Escape");
      await expect(sheet).toBeHidden();
      expect(await a.page.evaluate(() => (window as unknown as Fakes).__mic)).toBeNull();
    } finally {
      await a.ctx.close();
    }

    // Instagram's own browser can't listen, whatever it claims.
    const ig = await guest(browser, slug, {
      userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 7; wv) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36 Instagram 300.0",
    });
    try {
      await expect(ig.page.getByRole("button", { name: "Add Samosa" })).toBeVisible();
      await expect(ig.page.getByRole("button", { name: "Order by voice" })).toHaveCount(0);
    } finally {
      await ig.ctx.close();
    }
  });
});
