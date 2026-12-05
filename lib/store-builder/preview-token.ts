/**
 * Store builder — the draft preview link (`/preview/<draftId>.<token>`).
 *
 * token = base64url(HMAC-SHA256(AUTH_SECRET, "store-draft-preview:" + draftId + ":" + previewNonce)).
 * Only the nonce is stored (StoreDraft.previewNonce); rotating it (discard) kills every old link.
 *
 * A preview link is READ-ONLY. It never confers, implies or carries commit authority:
 * approving a draft happens only on /approve/<requestId>, in the owner's signed-in session
 * (lib/store-builder/approvals-server.ts).
 *
 * Pure (node:crypto only), server-side: it reads AUTH_SECRET.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

import { configuredAppOrigin } from "@/lib/canonical-host";

const DRAFT_ID_PATTERN = /^[a-z0-9]{16,40}$/;
/** 32-byte HMAC → 43 base64url characters, no padding. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function secret(): string {
  const s = process.env.AUTH_SECRET;
  if (!s) throw new Error("AUTH_SECRET is not set");
  return s;
}

function mac(draftId: string, nonce: string): Buffer {
  return createHmac("sha256", secret()).update(`store-draft-preview:${draftId}:${nonce}`, "utf8").digest();
}

export function previewToken(draftId: string, nonce: string): string {
  return mac(draftId, nonce).toString("base64url");
}

/** `<draftId>.<token>`, the path segment of a preview link. */
export function previewParam(draftId: string, nonce: string): string {
  return `${draftId}.${previewToken(draftId, nonce)}`;
}

export function previewUrl(draftId: string, nonce: string): string {
  // Same origin as appBaseUrl() (lib/storefront-razorpay.ts), without its Prisma import.
  return `${configuredAppOrigin(process.env)}/preview/${previewParam(draftId, nonce)}`;
}

/** Splits a preview path segment by shape only (no secret involved). null = malformed. */
export function parsePreviewParam(param: string): { draftId: string; token: string } | null {
  if (typeof param !== "string" || param.length > 100) return null;
  let decoded = param;
  try {
    decoded = decodeURIComponent(param);
  } catch {
    return null;
  }
  const dot = decoded.indexOf(".");
  if (dot < 0 || decoded.indexOf(".", dot + 1) >= 0) return null;
  const draftId = decoded.slice(0, dot);
  const token = decoded.slice(dot + 1);
  if (!DRAFT_ID_PATTERN.test(draftId) || !TOKEN_PATTERN.test(token)) return null;
  return { draftId, token };
}

/**
 * The draft id when `param` carries the right token for that draft's current `nonce`, else null.
 * Constant-time. The caller looks the nonce up by `parsePreviewParam(param).draftId` first.
 */
export function verifyPreviewParam(param: string, nonce: string | null | undefined): string | null {
  const parsed = parsePreviewParam(param);
  if (!parsed || !nonce) return null;
  const given = Buffer.from(parsed.token, "base64url");
  const expected = mac(parsed.draftId, nonce);
  if (given.length !== expected.length) return null;
  return timingSafeEqual(given, expected) ? parsed.draftId : null;
}
