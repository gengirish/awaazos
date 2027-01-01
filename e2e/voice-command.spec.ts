import { expect, test, type Page } from "@playwright/test";

import { CONTEXT_OPTIONS, createMenuItem, createVendorSession, openStoreForMenuOrders } from "./helpers/vendor";

/**
 * "Ask by voice" (lib/voice-command.ts). Speech capture is faked; the route is
 * real. Every phrase here is one the matcher knows, so no Anthropic call is made.
 * Changes (lib/voice-action.ts) are saved only by the tap on "Yes, …".
 *
 * Writes real rows (vendors, an order): throwaway Postgres only (CLAUDE.md).
 */

/** What the fake mic hears next, on a page that already has it. */
async function hearNext(page: Page, text: string) {
  await page.evaluate((t) => {
    (window as unknown as { __heard: string }).__heard = t;
  }, text);
}

/** Fake Web Speech: start() "hears" `text` (or `hearNext`'s) as one final phrase, then ends. */
async function fakeSpeech(page: Page, text: string) {
  await page.addInitScript((heard: string) => {
    (window as unknown as { __heard: string }).__heard = heard;
    class FakeRecognition {
      onresult: ((ev: unknown) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onend: ((ev: unknown) => void) | null = null;
      private timer = 0;
      start() {
        this.timer = window.setTimeout(() => {
          const said = (window as unknown as { __heard: string }).__heard;
          const phrase = Object.assign([{ transcript: said, confidence: 0.9 }], { isFinal: true });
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

  test("a spoken change is saved only after the tap, and only for this store", async ({ page, request, browser }) => {
    await createVendorSession(page, request, "voice-do", "/orders");
    const { slug } = await openStoreForMenuOrders(page);
    const item = await createMenuItem(page, { name: "Voice Samosa", priceInRupees: 20 });
    const placed = await request.post(`/api/s/${slug}/menu-orders`, {
      data: {
        items: [{ menuItemId: item.id, qty: 5 }],
        customerName: "Voice Vani",
        customerPhone: "+919848054331",
        fulfilmentType: "PICKUP",
        paymentMethod: "CASH",
      },
    });
    expect(placed.status(), await placed.text()).toBe(201);
    type Row = { billNumber: string; fulfilmentStatus: string; readyAt: string | null; paymentStatus: string };
    const readOrder = async () => {
      const { data } = (await (await page.request.get("/api/storefront-orders")).json()) as { data: Row[] | { orders: Row[] } };
      return (Array.isArray(data) ? data : data.orders)[0]!;
    };
    const readItem = async () => {
      const { data } = (await (await page.request.get("/api/menu")).json()) as {
        data: { id: string; isAvailable: boolean; stockLeft: number | null }[];
      };
      return data.find((i) => i.id === item.id)!;
    };
    const number = Number((await readOrder()).billNumber.split("-").pop());

    await fakeSpeech(page, `order ${number} is ready`);
    await page.goto("/orders");
    await page.getByRole("button", { name: "Ask by voice" }).click();
    const sheet = page.getByRole("dialog", { name: "Ask by voice" });
    const answer = sheet.getByTestId("voice-command-answer");
    const say = async (text: string) => {
      await hearNext(page, text);
      await sheet.getByRole("button", { name: "Start listening" }).click();
    };

    // Heard, not saved: "No" leaves the order alone.
    await expect(answer).toHaveText(`Mark order ${number} ready?`);
    await sheet.getByRole("button", { name: "No", exact: true }).click();
    await expect(answer).toHaveCount(0);
    expect(await readOrder()).toMatchObject({ fulfilmentStatus: "PLACED", readyAt: null });

    await say(`order ${number} is ready`);
    await sheet.getByRole("button", { name: "Yes, mark ready" }).click();
    await expect(answer).toHaveText(`Done. Order ${number} is updated.`);
    expect((await readOrder()).readyAt).not.toBeNull();

    // Handing over a cash order books the cash, and says so first.
    await say(`order ${number} picked up`);
    await expect(sheet.getByText("This also records ₹100 cash as received.")).toBeVisible();
    await sheet.getByRole("button", { name: "Yes, handed over" }).click();
    await expect(answer).toHaveText(`Done. Order ${number} is updated.`);
    expect(await readOrder()).toMatchObject({ fulfilmentStatus: "DELIVERED", paymentStatus: "PAID" });
    await say(`order ${number} picked up`);
    await expect(answer).toContainText("can't be changed that way now");

    await say("voice samosa 20 left");
    await expect(sheet.getByText("This starts counting stock")).toBeVisible();
    await sheet.getByRole("button", { name: "Yes, save stock" }).click();
    await expect(answer).toHaveText("Done. Voice Samosa stock is saved.");
    expect((await readItem()).stockLeft).toBe(20);

    await say("voice samosa is sold out");
    const yes = sheet.getByRole("button", { name: "Yes, sold out" });
    expect((await yes.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await yes.click();
    await expect(answer).toHaveText("Done. Voice Samosa is marked sold out.");
    expect((await readItem()).isAvailable).toBe(false);

    // The order board under the sheet has read its rows again.
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);

    // Another store neither finds the order nor can save the change.
    const other = await browser.newContext(CONTEXT_OPTIONS);
    const otherPage = await other.newPage();
    await createVendorSession(otherPage, other.request, "voice-do-other", "/orders");
    const res = await otherPage.request.post("/api/ai/command", { data: { transcript: `order ${number} is ready` } });
    const { data } = (await res.json()) as { data: { text: string; proposals: unknown[] } };
    expect(data.text).toBe(`I can't find order ${number}.`);
    expect(data.proposals).toEqual([]);
    const stolen = await otherPage.request.post(`/api/menu/${item.id}/stock`, { data: { set: 1 } });
    expect(stolen.status()).toBe(404);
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
