import { expect, test } from "@playwright/test";

/**
 * Instant demo store (/try, lib/try-store.ts). The generator itself is covered by
 * lib/__tests__/try-store.db.test.ts with a fake model; CI has no model key and no
 * Turnstile, so here we only pin what a deployment without TRY_STORE_ENABLED does:
 * the route isn't there, and nothing is created.
 */
test.describe("instant demo store, switched off", () => {
  test("POST /api/try-store answers 404 while TRY_STORE_ENABLED is off", async ({ request }) => {
    test.skip(process.env.TRY_STORE_ENABLED === "1", "the route is on in this environment");
    const res = await request.post("/api/try-store", {
      data: { category: "kitchen", prompt: "I make eggless cakes and brownies in Kondapur", turnstileToken: "x" },
      headers: { "Content-Type": "application/json" },
    });
    expect(res.status()).toBe(404);
  });
});
