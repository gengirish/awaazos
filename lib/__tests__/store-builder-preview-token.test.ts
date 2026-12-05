import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  parsePreviewParam,
  previewParam,
  previewToken,
  previewUrl,
  verifyPreviewParam,
} from "@/lib/store-builder/preview-token";

const DRAFT = "d0123456789abcdef01234567";
const NONCE = "nonce-aaaaaaaaaaaaaaaaaaaaaaaa";

describe("store-builder preview token", () => {
  const saved = { secret: process.env.AUTH_SECRET, url: process.env.AUTH_URL };
  beforeEach(() => {
    process.env.AUTH_SECRET = "test-secret-xxxxxxxxxxxxxxxxxxxxxxxxxxxx";
    process.env.AUTH_URL = "https://app.example.test";
  });
  afterEach(() => {
    process.env.AUTH_SECRET = saved.secret;
    process.env.AUTH_URL = saved.url;
  });

  it("is a 43-char base64url HMAC, stable for the same draft and nonce", () => {
    const t = previewToken(DRAFT, NONCE);
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(previewToken(DRAFT, NONCE)).toBe(t);
    expect(previewToken(DRAFT, "other-nonce")).not.toBe(t);
    expect(previewToken("d9999999999999999999999999", NONCE)).not.toBe(t);
  });

  it("builds /preview/<id>.<token> on the app origin", () => {
    const url = previewUrl(DRAFT, NONCE);
    expect(url).toMatch(/\/preview\/d0123456789abcdef01234567\.[A-Za-z0-9_-]{43}$/);
    expect(url).toContain(previewParam(DRAFT, NONCE));
  });

  it("verifies only the right token for the current nonce", () => {
    const param = previewParam(DRAFT, NONCE);
    expect(verifyPreviewParam(param, NONCE)).toBe(DRAFT);
    // A rotated nonce (discard) kills the old link.
    expect(verifyPreviewParam(param, "rotated")).toBeNull();
    expect(verifyPreviewParam(param, null)).toBeNull();
    expect(verifyPreviewParam(param, "")).toBeNull();
  });

  it("rejects a token moved to another draft, a flipped character and a different secret", () => {
    const token = previewToken(DRAFT, NONCE);
    expect(verifyPreviewParam(`d9999999999999999999999999.${token}`, NONCE)).toBeNull();
    const flipped = token.slice(0, 10) + (token[10] === "A" ? "B" : "A") + token.slice(11);
    expect(verifyPreviewParam(`${DRAFT}.${flipped}`, NONCE)).toBeNull();
    const param = previewParam(DRAFT, NONCE);
    process.env.AUTH_SECRET = "another-secret-yyyyyyyyyyyyyyyyyyyyyyyyy";
    expect(verifyPreviewParam(param, NONCE)).toBeNull();
  });

  it("parses by shape only and refuses malformed params", () => {
    const token = previewToken(DRAFT, NONCE);
    expect(parsePreviewParam(`${DRAFT}.${token}`)).toEqual({ draftId: DRAFT, token });
    for (const bad of [
      "",
      DRAFT,
      `${DRAFT}.`,
      `.${token}`,
      `${DRAFT}.${token}.x`,
      `${DRAFT.toUpperCase()}.${token}`,
      `${DRAFT}.${token.slice(1)}`,
      `${DRAFT}.${token}=`,
      `../${DRAFT}.${token}`,
      "%E0%A4%A",
      "x".repeat(200),
    ]) {
      expect(parsePreviewParam(bad)).toBeNull();
      expect(verifyPreviewParam(bad, NONCE)).toBeNull();
    }
  });

  it("throws without AUTH_SECRET rather than signing with an empty key", () => {
    delete process.env.AUTH_SECRET;
    expect(() => previewToken(DRAFT, NONCE)).toThrow();
  });
});
