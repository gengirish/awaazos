import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

// shared.ts → admin-api → rbac → next-auth, which doesn't load under Vitest; the session isn't used here.
vi.mock("@/lib/rbac", () => ({ AuthError: class extends Error {}, requirePlatformRole: vi.fn() }));

import { CHAT_MAX_BODY_BYTES, chatImagesSchema, readCappedJson, webChatCaller } from "@/app/api/admin/store-builder/shared";

describe("store-builder chat adapter helpers", () => {
  it("the caller is the signed-in user on the web_chat channel, with no API key", () => {
    expect(webChatCaller("u1")).toEqual({ userId: "u1", apiKeyId: null, scopes: ["demo_store:create"], channel: "web_chat" });
  });

  it("caps the body below Vercel's 4.5 MB limit", async () => {
    expect(CHAT_MAX_BODY_BYTES).toBeLessThan(4.5 * 1024 * 1024);
    const declared = new Request("http://x/", { method: "POST", body: "{}", headers: { "content-length": "9000000" } });
    await expect(readCappedJson(declared)).rejects.toBeInstanceOf(Error);
    const real = new Request("http://x/", { method: "POST", body: JSON.stringify({ t: "a".repeat(CHAT_MAX_BODY_BYTES) }) });
    await expect(readCappedJson(real)).rejects.not.toBeInstanceOf(z.ZodError);
  });

  it("parses JSON, treats an empty body as {} and turns bad JSON into a ZodError", async () => {
    expect(await readCappedJson(new Request("http://x/", { method: "POST", body: '{"a":1}' }))).toEqual({ a: 1 });
    expect(await readCappedJson(new Request("http://x/", { method: "POST" }))).toEqual({});
    await expect(readCappedJson(new Request("http://x/", { method: "POST", body: "{nope" }))).rejects.toBeInstanceOf(z.ZodError);
  });

  it("accepts 1 to 6 base64 photos of the three allowed types, never URLs", () => {
    const one = { base64: "AAAA", mime_type: "image/jpeg" };
    expect(chatImagesSchema.safeParse([one]).success).toBe(true);
    expect(chatImagesSchema.safeParse(Array(7).fill(one)).success).toBe(false);
    expect(chatImagesSchema.safeParse([]).success).toBe(false);
    expect(chatImagesSchema.safeParse([{ url: "https://e.com/a.jpg" }]).success).toBe(false);
    expect(chatImagesSchema.safeParse([{ base64: "AAAA", mime_type: "image/gif" }]).success).toBe(false);
  });
});
