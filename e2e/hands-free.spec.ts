import { expect, test, type Page } from "@playwright/test";

import { createMenuItem, createVendorSession, openStoreForMenuOrders } from "./helpers/vendor";

/**
 * Hands-free mode (lib/hands-free.ts): orders read aloud and moved along by voice. The
 * recogniser and the speaking voice are faked; the board's action route is real.
 *
 * Writes real rows (vendors, orders): throwaway Postgres only (CLAUDE.md).
 */

type Fakes = { __mic: { hear: (text: string) => void } | null; __spoken: string[] };

/** A mic that stays open until stopped and hears what `say` tells it, and a voice that takes 50 ms. */
async function fakeVoice(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Fakes & Record<string, unknown>;
    w.__mic = null;
    w.__spoken = [];
    class FakeRecognition {
      onresult: ((ev: unknown) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onend: ((ev: unknown) => void) | null = null;
      private heard: unknown[] = [];
      start() {
        w.__mic = this;
      }
      hear(text: string) {
        this.heard.push(Object.assign([{ transcript: text, confidence: 0.9 }], { isFinal: true }));
        this.onresult?.({ results: this.heard, resultIndex: this.heard.length - 1 });
      }
      stop() {
        this.abort();
      }
      abort() {
        if (w.__mic === this) w.__mic = null;
        this.onerror?.({ error: "aborted" });
        this.onend?.(new Event("end"));
      }
    }
    w.SpeechRecognition = FakeRecognition;
    w.webkitSpeechRecognition = FakeRecognition;
    Object.defineProperty(window, "speechSynthesis", {
      value: {
        speaking: false,
        pending: false,
        getVoices: () => [],
        cancel: () => undefined,
        speak: (u: SpeechSynthesisUtterance) => {
          if (u.text.trim()) w.__spoken.push(u.text);
          window.setTimeout(() => u.onend?.(new Event("end") as SpeechSynthesisEvent), 50);
        },
      },
    });
  });
}

async function say(page: Page, text: string) {
  // The mic is off while an answer is read out.
  await page.waitForFunction(() => (window as unknown as Fakes).__mic !== null);
  await page.evaluate((t) => (window as unknown as Fakes).__mic!.hear(t), text);
}

const micIsOn = (page: Page) => page.evaluate(() => (window as unknown as Fakes).__mic !== null);

test("hands-free: orders are read aloud, and only a yes marks one ready", async ({ page, request }) => {
  test.setTimeout(180_000);
  await createVendorSession(page, request, "hands-free", "/orders");
  const { slug } = await openStoreForMenuOrders(page);
  const item = await createMenuItem(page, { name: "Handy Samosa", priceInRupees: 20 });
  for (const qty of [2, 3]) {
    const placed = await request.post(`/api/s/${slug}/menu-orders`, {
      data: {
        items: [{ menuItemId: item.id, qty }],
        customerName: "Secret Sunita",
        customerPhone: "+919848054331",
        fulfilmentType: "PICKUP",
        paymentMethod: "CASH",
      },
    });
    expect(placed.status(), await placed.text()).toBe(201);
  }
  type Row = { id: string; billNumber: string; createdAt: string; readyAt: string | null };
  const rows = async () => {
    const { data } = (await (await page.request.get("/api/storefront-orders")).json()) as { data: Row[] };
    return data.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  };
  const placed = await rows();
  for (const o of placed) {
    expect((await page.request.patch(`/api/storefront-orders/${o.id}`, { data: { action: "confirm" } })).ok()).toBe(true);
  }
  const [first, second] = placed.map((o) => Number(o.billNumber.split("-").pop()));

  await fakeVoice(page);
  await page.goto("/orders");
  await page.getByRole("tab", { name: /^To make/ }).click();
  await page.getByRole("button", { name: /Hands-free/ }).click();
  const dialog = page.getByRole("dialog", { name: "Hands-free" });
  await expect(dialog.getByText("keeps listening to what is said near this device")).toBeVisible();
  expect(await micIsOn(page)).toBe(false);
  await dialog.getByRole("button", { name: "Start" }).click();

  const said = dialog.getByTestId("hands-free-said");
  await expect(said).toHaveText(`Order ${first}. 2 Handy Samosa. Pickup.`);
  await expect(dialog.getByTestId("hands-free-status")).toHaveText("Listening…");

  await say(page, "next");
  await expect(said).toHaveText(`Order ${second}. 3 Handy Samosa. Pickup.`);
  await expect(dialog.getByRole("heading", { name: `Order ${second}` })).toBeVisible();
  await say(page, "total");
  await expect(said).toHaveText("2 orders left: 5 Handy Samosa.");
  await say(page, "back");
  await expect(said).toContainText(`Order ${first}.`);

  // Talk in the kitchen does nothing, and neither does "yes" to no question, nor "no".
  await say(page, "the rice is ready to serve");
  await say(page, "yes");
  await say(page, "ready");
  await expect(said).toHaveText(`Mark order ${first} ready? Say yes or no.`);
  await say(page, "no");
  await expect(said).toHaveText("OK, not marked.");
  expect((await rows()).map((o) => o.readyAt)).toEqual([null, null]);

  await say(page, "ready");
  await expect(said).toContainText("Say yes or no");
  await say(page, "yes");
  await expect(said).toHaveText(`Order ${first} is ready. Order ${second}. 3 Handy Samosa. Pickup.`);
  expect((await rows()).map((o) => o.readyAt !== null)).toEqual([true, false]);

  await say(page, "undo");
  await expect(said).toContainText(`Order ${first} is back on the list.`);
  expect((await rows()).map((o) => o.readyAt)).toEqual([null, null]);

  // The same by tapping, with thumb-sized buttons.
  for (const name of ["Mark ready", "Next", "Back", "Repeat", "Total", "Stop listening"]) {
    expect((await dialog.getByRole("button", { name }).boundingBox())?.height, name).toBeGreaterThanOrEqual(40);
  }
  await dialog.getByRole("button", { name: "Mark ready" }).click();
  await expect(said).toContainText(`Order ${first} is ready.`);
  await dialog.getByRole("button", { name: "Mark ready" }).click();
  await expect(said).toHaveText(`Order ${second} is ready. Nothing left on this list.`);
  expect((await rows()).every((o) => o.readyAt !== null)).toBe(true);

  // Stop, listen again, and closing releases the mic.
  await say(page, "stop");
  await expect(dialog.getByTestId("hands-free-status")).toHaveText("Not listening");
  expect(await micIsOn(page)).toBe(false);
  await dialog.getByRole("button", { name: "Listen" }).click();
  await expect.poll(() => micIsOn(page)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(await micIsOn(page)).toBe(false);

  const spoken = await page.evaluate(() => (window as unknown as Fakes).__spoken.join("\n"));
  expect(spoken).toContain("Handy Samosa");
  expect(spoken).not.toMatch(/Sunita|98480/);
});
