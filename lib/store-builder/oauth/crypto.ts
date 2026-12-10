/**
 * OAuth secrets and PKCE, the pure half. Every secret is a prefix + 32 random bytes (base64url,
 * 43 chars); only its SHA-256 (hex) is stored. Never log one, its hash, a code verifier or an
 * Authorization header.
 *
 *   awzo_  access token (1 h)       awzr_  refresh token (30 days, rotated)
 *   awzc_  DCR client id (public)   awzg_  authorization code (60 s, single use)
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const ACCESS_TOKEN_PREFIX = "awzo_";
export const REFRESH_TOKEN_PREFIX = "awzr_";
export const CLIENT_ID_PREFIX = "awzc_";
export const CODE_PREFIX = "awzg_";

type Prefix = typeof ACCESS_TOKEN_PREFIX | typeof REFRESH_TOKEN_PREFIX | typeof CLIENT_ID_PREFIX | typeof CODE_PREFIX;

export function generateSecret(prefix: Prefix): string {
  return prefix + randomBytes(32).toString("base64url");
}

export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

/** Shape check only (prefix + 43 base64url chars). */
export function looksLike(prefix: Prefix, value: string): boolean {
  return value.length === prefix.length + 43 && value.startsWith(prefix) && /^[A-Za-z0-9_-]{43}$/.test(value.slice(prefix.length));
}

/** RFC 7636: 43–128 unreserved characters. */
const VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;
/** base64url(SHA-256) is always 43 characters, no padding. */
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function isValidCodeChallenge(challenge: string): boolean {
  return CHALLENGE_PATTERN.test(challenge);
}

export function s256Challenge(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

/** S256 only; `plain` is never accepted (the challenge method is checked at authorize). */
export function verifyPkceS256(verifier: string, challenge: string): boolean {
  if (!VERIFIER_PATTERN.test(verifier) || !CHALLENGE_PATTERN.test(challenge)) return false;
  const a = Buffer.from(s256Challenge(verifier), "utf8");
  const b = Buffer.from(challenge, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}
