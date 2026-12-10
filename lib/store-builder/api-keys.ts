/**
 * Store-builder API keys (MCP), the pure half: key format, hashing, the Bearer header
 * and who may hold keys. No Prisma, no network. The server half is api-keys-server.ts.
 *
 * A key is `awzk_` + 32 random bytes in base64url (43 chars). Only its SHA-256 (hex) is
 * stored; the first 9 characters are kept to tell keys apart in the list. The raw key is
 * shown once, when made. Never log a key, its hash or an Authorization header.
 */
import { createHash, randomBytes } from "node:crypto";

import type { UserRole } from "@prisma/client";

export const API_KEY_PREFIX = "awzk_";
/** Characters of the raw key kept for display ("awzk_3f9a"). */
export const API_KEY_DISPLAY_PREFIX_LENGTH = 9;
/** Active (unrevoked) keys one user may hold. */
export const MAX_ACTIVE_KEYS_PER_USER = 5;
export const API_KEY_NAME_MAX = 60;

const KEY_BYTES = 32;
/** 32 bytes → 43 base64url characters, no padding. */
const KEY_PATTERN = /^awzk_[A-Za-z0-9_-]{43}$/;

/** A new raw key. Show it once; store only hashApiKey(key). */
export function generateApiKey(): string {
  return API_KEY_PREFIX + randomBytes(KEY_BYTES).toString("base64url");
}

/** SHA-256 hex of the full key: what McpApiKey.keyHash holds. */
export function hashApiKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

export function apiKeyDisplayPrefix(key: string): string {
  return key.slice(0, API_KEY_DISPLAY_PREFIX_LENGTH);
}

/** Shape check only (prefix + length + alphabet); says nothing about whether the key exists. */
export function looksLikeApiKey(key: string): boolean {
  return KEY_PATTERN.test(key);
}

/**
 * The token from `Authorization: Bearer <token>`. The scheme is case-insensitive; any other
 * scheme, a missing token, or extra words → null.
 */
export function parseBearer(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /^[ \t]*bearer[ \t]+([^\s]+)[ \t]*$/i.exec(header);
  return m ? m[1] : null;
}

const ROLE_RANK: Record<UserRole, number> = { USER: 0, SALES: 1, ADMIN: 2, SUPER_ADMIN: 3 };

/** Pilot: platform SALES and above hold keys (re-checked on every call, so a demotion kills them). */
export function roleCanHoldApiKeys(role: UserRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK.SALES;
}

/** ADMIN and above list and revoke anyone's keys; SALES only their own. */
export function roleCanManageAllApiKeys(role: UserRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK.ADMIN;
}
