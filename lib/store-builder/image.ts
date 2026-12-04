/**
 * Store-builder image intake: base64 / https URL / bytes → validated, metadata-free images.
 * No Prisma, no new dependency, no image library: the container formats are parsed by hand.
 *
 *  - Count and size first (MAX_IMAGES_PER_CALL, IMAGE_MAX_BYTES); base64 is measured before
 *    it is decoded, URL downloads are cut off as soon as they pass the cap.
 *  - Type comes from MAGIC BYTES only (JPEG, PNG, WebP). A declared mime type is ignored.
 *  - Metadata is stripped (lib/store-builder/image-strip.ts): EXIF can carry GPS, the phone's
 *    serial and the owner's name, and these images are stored and may become public photos.
 *  - URL fetch is SSRF-safe (lib/store-builder/image-fetch.ts).
 *
 * Every rejection is StoreBuilderError("image_rejected", 400) naming the image index and the fix.
 * Image bytes are never logged.
 */
import { createHash } from "node:crypto";

import { StoreBuilderError } from "@/lib/store-builder/errors";
import { IMAGE_MAX_BYTES, MAX_IMAGES_PER_CALL } from "@/lib/store-builder/constants";
import { fetchImageUrl, ImageFetchError, type ImageFetchDeps } from "@/lib/store-builder/image-fetch";
import { detectImageType, stripImageMetadata, ImageFormatError } from "@/lib/store-builder/image-strip";
import type { ImageInput, IngestedImage } from "@/lib/store-builder/types";

export { detectImageType, stripImageMetadata } from "@/lib/store-builder/image-strip";

const MAX_MB = Math.round(IMAGE_MAX_BYTES / (1024 * 1024));

function reject(index: number, why: string): StoreBuilderError {
  return new StoreBuilderError("image_rejected", 400, `images[${index}]: ${why}`, { index });
}

const DATA_URL = /^data:([a-z0-9.+/-]*)?(;[a-z0-9=._-]+)*;base64,/i;
const BASE64 = /^[A-Za-z0-9+/_-]*={0,2}$/;

/** base64 (optionally a data: URL) → bytes, refusing oversize input BEFORE decoding. */
export function decodeBase64Image(data: string, index: number): Uint8Array {
  let s = data.trim();
  const m = DATA_URL.exec(s);
  if (m) s = s.slice(m[0].length);
  else if (/^data:/i.test(s)) throw reject(index, "is a data: URL that is not base64. Send the image as base64.");
  // Every 4 base64 chars carry 3 bytes. Cheap bound first (room for line breaks), then the exact
  // decoded length once whitespace is gone, all before anything is decoded.
  const tooBig = () => reject(index, `is larger than ${MAX_MB} MB. Send a smaller or more compressed image.`);
  if (s.length > Math.ceil((IMAGE_MAX_BYTES * 4) / 3) * 1.05 + 64) throw tooBig();
  s = s.replace(/\s+/g, "");
  const padding = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  if (Math.floor((s.length * 3) / 4) - padding > IMAGE_MAX_BYTES) throw tooBig();
  if (s.length === 0) throw reject(index, "is empty. Send the image bytes as base64.");
  if (!BASE64.test(s)) throw reject(index, "is not valid base64. Send the raw image file encoded as base64.");
  const bytes = new Uint8Array(Buffer.from(s, s.includes("-") || s.includes("_") ? "base64url" : "base64"));
  if (bytes.length === 0) throw reject(index, "is empty after decoding. Send the image bytes as base64.");
  return bytes;
}

function toIngested(raw: Uint8Array, index: number): IngestedImage {
  if (raw.length === 0) throw reject(index, "is empty.");
  if (raw.length > IMAGE_MAX_BYTES) {
    throw reject(index, `is larger than ${MAX_MB} MB. Send a smaller or more compressed image.`);
  }
  const mime = detectImageType(raw);
  if (!mime) {
    throw reject(index, "is not a JPEG, PNG or WebP image (checked from the file's bytes). Send a photo or screenshot in one of those formats.");
  }
  let stripped;
  try {
    stripped = stripImageMetadata(raw, mime);
  } catch (e) {
    if (e instanceof ImageFormatError) {
      throw reject(index, `looks like a ${mime.slice(6).toUpperCase()} but is damaged or truncated (${e.message}). Re-export or re-send the image.`);
    }
    throw e;
  }
  return {
    bytes: stripped.bytes,
    mime,
    sha256: createHash("sha256").update(stripped.bytes).digest("hex"),
    width: stripped.width,
    height: stripped.height,
  };
}

/**
 * Validate, fetch (for URLs) and strip every image. Throws StoreBuilderError("image_rejected")
 * with the index and reason; `deps` is for tests (DNS and HTTP fakes).
 */
export async function ingestImages(inputs: ImageInput[], deps?: ImageFetchDeps): Promise<IngestedImage[]> {
  if (!Array.isArray(inputs)) {
    throw new StoreBuilderError("image_rejected", 400, "images must be an array of { kind, … } objects.");
  }
  if (inputs.length > MAX_IMAGES_PER_CALL) {
    throw new StoreBuilderError(
      "image_rejected",
      400,
      `Too many images: ${inputs.length}. Send at most ${MAX_IMAGES_PER_CALL} per call; add the rest with another call.`,
      { count: inputs.length, max: MAX_IMAGES_PER_CALL },
    );
  }
  const out: IngestedImage[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i];
    let raw: Uint8Array;
    if (!input || typeof input !== "object") throw reject(i, "must be an object with kind base64, url or bytes.");
    if (input.kind === "base64") {
      if (typeof input.data !== "string") throw reject(i, "has no base64 data string.");
      raw = decodeBase64Image(input.data, i);
    } else if (input.kind === "bytes") {
      if (!(input.bytes instanceof Uint8Array)) throw reject(i, "has no bytes.");
      raw = input.bytes;
    } else if (input.kind === "url") {
      if (typeof input.url !== "string") throw reject(i, "has no url string.");
      try {
        raw = await fetchImageUrl(input.url, deps);
      } catch (e) {
        if (e instanceof ImageFetchError) throw reject(i, `the link ${e.message}`);
        throw reject(i, "the link could not be downloaded. Send the image as base64 instead.");
      }
    } else {
      throw reject(i, "has an unknown kind. Use base64, url or bytes.");
    }
    out.push(toIngested(raw, i));
  }
  return out;
}
