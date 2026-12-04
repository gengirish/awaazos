/**
 * Draft images in a PRIVATE Vercel Blob store (STORE_BUILDER_BLOB_READ_WRITE_TOKEN), never the
 * public store that holds menu photos: a profile screenshot can show other people's names and
 * numbers. Same pattern as lib/payment-proof.ts. Server only.
 *
 * Pathname: store-drafts/<draftId>/<random>.<ext> (+ Blob's own random suffix). No store name,
 * phone or file name in it. The URL is useless without the token and must never reach a browser;
 * previews go through an authenticated proxy that calls readDraftImage.
 *
 * Never logs URLs or bytes: failures log the error class name only.
 */
import { randomBytes } from "node:crypto";

import { del, get, put } from "@vercel/blob";

import { env } from "@/lib/env";
import { IMAGE_MAX_BYTES } from "@/lib/store-builder/constants";
import { StoreBuilderError } from "@/lib/store-builder/errors";
import { logger } from "@/lib/logger";
import type { IngestedImage } from "@/lib/store-builder/types";

const EXT: Record<IngestedImage["mime"], string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const DRAFT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The token, or an actionable error naming the env var (server misconfiguration → 500/503 upstream). */
export function draftImageToken(): string {
  const token = env.STORE_BUILDER_BLOB_READ_WRITE_TOKEN;
  if (!token) {
    throw new StoreBuilderError(
      "not_configured",
      503,
      "Store-builder image storage is not configured: set STORE_BUILDER_BLOB_READ_WRITE_TOKEN to the read-write token of a PRIVATE Vercel Blob store (not BLOB_READ_WRITE_TOKEN, which is the public store).",
    );
  }
  return token;
}

/** Only our own private draft blobs are ever read or deleted through this module. */
function isDraftBlobUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && u.hostname.endsWith(".blob.vercel-storage.com") && u.pathname.startsWith("/store-drafts/");
  } catch {
    return false;
  }
}

export async function putDraftImage(draftId: string, img: IngestedImage): Promise<{ blobUrl: string }> {
  if (!DRAFT_ID.test(draftId)) throw new Error("putDraftImage: invalid draft id");
  const ext = EXT[img.mime];
  if (!ext) throw new Error("putDraftImage: unsupported image type");
  const token = draftImageToken();
  const name = randomBytes(12).toString("hex");
  try {
    const blob = await put(`store-drafts/${draftId}/${name}.${ext}`, Buffer.from(img.bytes), {
      access: "private",
      token,
      contentType: img.mime,
      addRandomSuffix: true,
    });
    return { blobUrl: blob.url };
  } catch (e) {
    logger.error({ event: "store_draft_image_put_failed", error: e instanceof Error ? e.name : "unknown" });
    throw e;
  }
}

/** Bytes of a stored draft image (for preview proxying and promotion to a public store image). */
export async function readDraftImage(blobUrl: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
  if (!isDraftBlobUrl(blobUrl)) return null;
  const token = draftImageToken();
  let res;
  try {
    res = await get(blobUrl, { access: "private", token, useCache: false });
  } catch (e) {
    logger.warn({ event: "store_draft_image_read_failed", error: e instanceof Error ? e.name : "unknown" });
    return null;
  }
  if (!res || res.statusCode !== 200 || !res.stream) return null;
  const reader = res.stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > IMAGE_MAX_BYTES) {
      await reader.cancel();
      return null; // we never stored anything this big
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    bytes.set(c, o);
    o += c.length;
  }
  return { bytes, mime: res.blob.contentType };
}

/** Best effort; logs failures without URLs. Never throws. */
export async function deleteDraftImageBlobs(blobUrls: string[]): Promise<void> {
  const urls = blobUrls.filter(isDraftBlobUrl);
  if (urls.length === 0) return;
  let token: string;
  try {
    token = draftImageToken();
  } catch {
    logger.error({ event: "store_draft_image_delete_skipped", reason: "token_missing", count: urls.length });
    return;
  }
  for (let i = 0; i < urls.length; i += 100) {
    try {
      await del(urls.slice(i, i + 100), { token });
    } catch (e) {
      logger.error({ event: "store_draft_image_delete_failed", error: e instanceof Error ? e.name : "unknown", count: urls.length });
    }
  }
}
