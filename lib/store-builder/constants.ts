/**
 * Store-builder limits. Env overrides are read at call time (server only) so a change
 * needs no rebuild; every value has a safe default.
 */

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

/** How long an open draft (and its images) lives. */
export const draftTtlHours = () => intEnv("STORE_DRAFT_TTL_HOURS", 168, 1, 720);
/** How long an unclaimed store-builder demo store lives. */
export const demoStoreTtlDays = () => intEnv("DEMO_STORE_TTL_DAYS", 14, 1, 90);
/** Per key, per rolling 24 h. */
export const dailyDraftCap = () => intEnv("STORE_BUILDER_DAILY_DRAFT_CAP", 20, 1, 500);
export const dailyStoreCap = () => intEnv("STORE_BUILDER_DAILY_STORE_CAP", 10, 1, 200);

/** An approval is good for this long after the owner presses Approve. */
export const APPROVAL_TTL_MINUTES = 30;
/** The approval link (pending request) stops working after this. */
export const APPROVAL_REQUEST_TTL_HOURS = 24;

export const MAX_IMAGES_PER_CALL = 6;
export const MAX_IMAGES_PER_DRAFT = 20;
/** Same cap as every other upload in the app (lib/blob-image.ts). */
export const IMAGE_MAX_BYTES = 4 * 1024 * 1024;
export const MAX_TEXT_CHARS = 8_000;
export const MAX_DRAFT_ITEMS = 100;
export const MAX_OPEN_DRAFTS_PER_USER = 50;

/** Below this a field is listed as low confidence. */
export const LOW_CONFIDENCE = 0.6;

/** createDemoStore external_ref for a draft: commit idempotency rides on Vendor.demoExternalRef. */
export function draftExternalRef(draftId: string): string {
  return `sb-${draftId.toLowerCase()}`;
}
