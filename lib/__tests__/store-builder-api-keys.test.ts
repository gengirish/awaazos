import { describe, expect, it } from "vitest";

import {
  API_KEY_PREFIX,
  apiKeyDisplayPrefix,
  generateApiKey,
  hashApiKey,
  looksLikeApiKey,
  parseBearer,
  roleCanHoldApiKeys,
  roleCanManageAllApiKeys,
} from "@/lib/store-builder/api-keys";

describe("store-builder API keys (pure)", () => {
  it("generates awzk_ + 32 random bytes in base64url", () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(a.startsWith(API_KEY_PREFIX)).toBe(true);
    expect(a).toHaveLength(5 + 43);
    expect(Buffer.from(a.slice(5), "base64url")).toHaveLength(32);
    expect(a).not.toBe(b);
    expect(looksLikeApiKey(a)).toBe(true);
  });

  it("hashes to sha256 hex, deterministically", () => {
    const key = generateApiKey();
    expect(hashApiKey(key)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashApiKey(key)).toBe(hashApiKey(key));
    expect(hashApiKey(key)).not.toBe(hashApiKey(generateApiKey()));
    expect(hashApiKey("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("keeps the first 9 characters for display", () => {
    const key = generateApiKey();
    expect(apiKeyDisplayPrefix(key)).toBe(key.slice(0, 9));
    expect(apiKeyDisplayPrefix(key).startsWith("awzk_")).toBe(true);
  });

  it("rejects strings that are not our key shape", () => {
    expect(looksLikeApiKey("")).toBe(false);
    expect(looksLikeApiKey("awzk_short")).toBe(false);
    expect(looksLikeApiKey(`sk_x_${"a".repeat(43)}`)).toBe(false);
    expect(looksLikeApiKey(`awzk_${"a".repeat(42)}+`)).toBe(false);
    expect(looksLikeApiKey(`awzk_${"a".repeat(44)}`)).toBe(false);
  });

  it("parses Bearer with a case-insensitive scheme and nothing else", () => {
    expect(parseBearer("Bearer abc")).toBe("abc");
    expect(parseBearer("bearer abc")).toBe("abc");
    expect(parseBearer("BEARER   abc  ")).toBe("abc");
    expect(parseBearer(null)).toBeNull();
    expect(parseBearer(undefined)).toBeNull();
    expect(parseBearer("")).toBeNull();
    expect(parseBearer("Bearer")).toBeNull();
    expect(parseBearer("Bearer ")).toBeNull();
    expect(parseBearer("Basic abc")).toBeNull();
    expect(parseBearer("Token abc")).toBeNull();
    expect(parseBearer("abc")).toBeNull();
    expect(parseBearer("Bearer abc def")).toBeNull();
    expect(parseBearer("Bearerabc")).toBeNull();
  });

  it("lets SALES and above hold keys, ADMIN and above manage everyone's", () => {
    expect(roleCanHoldApiKeys("USER")).toBe(false);
    expect(roleCanHoldApiKeys("SALES")).toBe(true);
    expect(roleCanHoldApiKeys("ADMIN")).toBe(true);
    expect(roleCanHoldApiKeys("SUPER_ADMIN")).toBe(true);
    expect(roleCanManageAllApiKeys("SALES")).toBe(false);
    expect(roleCanManageAllApiKeys("ADMIN")).toBe(true);
    expect(roleCanManageAllApiKeys("SUPER_ADMIN")).toBe(true);
  });
});
