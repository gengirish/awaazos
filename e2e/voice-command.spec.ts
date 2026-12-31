import { expect, test, type Page } from "@playwright/test";

import { CONTEXT_OPTIONS, createMenuItem, createVendorSession, openStoreForMenuOrders } from "./helpers/vendor";

/**
 * "Ask by voice" (lib/voice-command.ts). Speech capture is faked; the route is
 * real. Every phrase here is one the matcher knows, so no Anthropic call is made.
 *
 * Writes real rows (vendors, an order): throwaway Postgres only (CLAUDE.md).
 */

/** Fake Web Speech: start() "hears" `text` as one final phrase, then ends. */
async function fakeSpeech(page: Page, text: string) {
  await page.addInitScript((heard: string) => {
    class FakeRecognition {
      onresult: ((ev: unknown) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onend: ((ev: unknown) => void) | null = null;
      private timer = 0;
      start() {
        this.timer = window.setTimeout(() => {
          const phrase = Object.assign([{ transcript: heard, confidence: 0.9 }], { isFinal: true });
          this.onresult?.({ results: [phrase], resultIndex: 0 });
          this.onend?.(new Event("end"));
        }, 300);
      }
      stop() {
        window.clearTimeout(this.timer);
        this.onend?.(new Event("end"));
      }
      abort() {
        window.clearTimeout(this.timer);
        this.onerror?.({ error: "aborted" });
        this.onend?.(new Event("end"));
      }
    }
    const w = window as unknown as Record<string, unknown>;
    w.SpeechRecognition = FakeRecognition;
    w.webkitSpeechRecognition = FakeRecognition;
  }, text);
}

test.describe("ask by voice", () => {
  test.describe.configure({ timeout: 180_000 });

  test("speak a question, tap a question, and only this store's orders are counted", async ({
    page,
    request,
    browser,
  }) => {
    await createVendorSession(page, request, "voice-ask", "/orders");
    const { slug } = await openStoreForMenuOrders(page);
    const item = await createMenuItem(page, { name: "Voice Laddu", priceInRupees: 150 });
    const placed = await request.post(`/api/s/${slug}/menu-orders`, {
      data: {
        items: [{ menuItemId: item.id, qty: 2 }],
        customerName: "Voice Vani",
        customerPhone: "+919848054331",
        fulfilmentType: "PICKUP",
        paymentMethod: "CASH",
      },
    });
    expect(placed.status(), await placed.text()).toBe(201);

    await fakeSpeech(page, "how many orders today");
    await page.goto("/orders");
    const fab = page.getByRole("button", { name: "Ask by voice" });
    const box = await fab.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
    await fab.click();

    const sheet = page.getByRole("dialog", { name: "Ask by voice" });
    const answer = sheet.getByTestId("voice-command-answer");
    await expect(answer).toHaveText("1 online order today. 1 to accept.");

    await sheet.getByRole("button", { name: "How much is left to collect?" }).click();
    await expect(answer).toHaveText("₹300 to collect from 1 order.");
    await sheet.getByRole("button", { name: "What do I make today?" }).click();
    await expect(answer).toHaveText("For today: 2 Voice Laddu.");
    await sheet.getByRole("link", { name: "Open Prep sheet" }).click();
    await expect(page).toHaveURL(/\/orders\/prep\?date=/);

    // Another store hears nothing of it.
    const other = await browser.newContext(CONTEXT_OPTIONS);
    const otherPage = await other.newPage();
    await createVendorSession(otherPage, other.request, "voice-other", "/orders");
    const res = await otherPage.request.post("/api/ai/command", { data: { ask: "orders_today" } });
    expect(((await res.json()) as { data: { text: string } }).data.text).toBe("No online orders yet today.");
    await other.close();
  });

  test("saying a screen opens it; the counter and the pre-order form keep their own mic", async ({ page, request }) => {
    await createVendorSession(page, request, "voice-open", "/orders");
    await fakeSpeech(page, "open settings");
    await page.goto("/orders");
    const fab = page.getByRole("button", { name: "Ask by voice" });
    await fab.click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(fab).toBeVisible();

    for (const path of ["/pos", "/drops/new"]) {
      await page.goto(path);
      await expect(page.getByRole("heading").first()).toBeVisible();
      await expect(fab).toHaveCount(0);
    }
  });
});
