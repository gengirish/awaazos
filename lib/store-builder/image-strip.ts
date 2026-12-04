/**
 * Magic-byte type detection and metadata stripping for JPEG, PNG and WebP, by hand (no image
 * library, no new dependency). Pixels are never decoded or re-encoded: only container
 * segments/chunks that carry metadata are dropped, so the image data is byte-identical.
 *
 * What goes:
 *  - JPEG: APP1…APP15 and COM segments (EXIF, XMP, IPTC/Photoshop, MPF and its trailing
 *    secondary images, maker notes, comments), and any bytes after EOI.
 *    Kept: APP0 (JFIF/JFXX), APP2 "ICC_PROFILE" (a colour profile, no personal data; dropping it
 *    shifts colours on wide-gamut phone photos that may become the store's product photos) and
 *    APP14 "Adobe" (colour-transform flags without which CMYK/YCCK JPEGs decode with wrong colours).
 *  - PNG: eXIf, tEXt, zTXt, iTXt and tIME chunks, and any bytes after IEND. Chunks are
 *    self-contained (own CRC), so nothing else is recomputed.
 *  - WebP: EXIF and "XMP " chunks; the VP8X EXIF/XMP flags are cleared and the RIFF size fixed.
 *    ICCP is kept (same reason as JPEG).
 */

export type ImageMime = "image/jpeg" | "image/png" | "image/webp";

/** A container that does not parse; the message names what was wrong (no bytes in it). */
export class ImageFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageFormatError";
  }
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Type from the first bytes only; null for anything that is not JPEG, PNG or WebP. */
export function detectImageType(b: Uint8Array): ImageMime | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && PNG_SIG.every((v, i) => b[i] === v)) return "image/png";
  if (b.length >= 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return "image/webp";
  return null;
}

export type StrippedImage = { bytes: Uint8Array; width: number | null; height: number | null };

export function stripImageMetadata(b: Uint8Array, mime: ImageMime): StrippedImage {
  if (mime === "image/jpeg") return stripJpeg(b);
  if (mime === "image/png") return stripPng(b);
  return stripWebp(b);
}

function ascii(b: Uint8Array, at: number, len: number): string {
  let s = "";
  for (let i = at; i < at + len && i < b.length; i++) s += String.fromCharCode(b[i]!);
  return s;
}

function concat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ─── JPEG ───────────────────────────────────────────────────────────

const SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function keepJpegSegment(marker: number, b: Uint8Array, dataAt: number, dataLen: number): boolean {
  if (marker === 0xfe) return false; // COM
  if (marker === 0xe0) return true; // APP0 JFIF / JFXX
  if (marker === 0xe2) return dataLen >= 12 && ascii(b, dataAt, 12) === "ICC_PROFILE\0";
  if (marker === 0xee) return dataLen >= 5 && ascii(b, dataAt, 5) === "Adobe";
  if (marker >= 0xe1 && marker <= 0xef) return false; // APP1…APP15
  return true;
}

/**
 * Walk the marker segments. Entropy-coded data after each SOS is copied verbatim up to the
 * next real marker (FF followed by neither 00 nor RSTn), then the walk continues, so
 * progressive scans and the DHT/DQT between them survive and APPn between scans is still
 * dropped. Output ends at EOI.
 */
export function stripJpeg(b: Uint8Array): StrippedImage {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) throw new ImageFormatError("no JPEG start marker");
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let width: number | null = null;
  let height: number | null = null;
  let p = 2;
  let sawEoi = false;
  let sawSos = false;
  while (p < b.length) {
    if (b[p] !== 0xff) throw new ImageFormatError("expected a marker");
    while (p < b.length && b[p] === 0xff) p++; // fill bytes
    if (p >= b.length) break;
    const marker = b[p]!;
    p++;
    if (marker === 0xd9) {
      parts.push(new Uint8Array([0xff, 0xd9]));
      sawEoi = true;
      break;
    }
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      parts.push(new Uint8Array([0xff, marker]));
      continue;
    }
    if (p + 2 > b.length) throw new ImageFormatError("segment header truncated");
    const len = (b[p]! << 8) | b[p + 1]!;
    if (len < 2 || p + len > b.length) throw new ImageFormatError("segment length out of range");
    const dataAt = p + 2;
    const dataLen = len - 2;
    if (SOF_MARKERS.has(marker) && dataLen >= 5 && width === null) {
      height = (b[dataAt + 1]! << 8) | b[dataAt + 2]!;
      width = (b[dataAt + 3]! << 8) | b[dataAt + 4]!;
    }
    if (keepJpegSegment(marker, b, dataAt, dataLen)) parts.push(b.subarray(p - 2, p + len));
    p += len;
    if (marker === 0xda) {
      sawSos = true;
      const start = p;
      while (p < b.length) {
        if (b[p] === 0xff && p + 1 < b.length) {
          const n = b[p + 1]!;
          if (n === 0x00 || (n >= 0xd0 && n <= 0xd7) || n === 0xff) {
            p += n === 0xff ? 1 : 2;
            continue;
          }
          break;
        }
        p++;
      }
      parts.push(b.subarray(start, p));
    }
  }
  if (!sawSos) throw new ImageFormatError("no image data (SOS) found");
  if (!sawEoi) parts.push(new Uint8Array([0xff, 0xd9])); // truncated file: close it so decoders stop cleanly
  return { bytes: concat(parts), width: width || null, height: height || null };
}

/** Marker list of a JPEG (for tests and diagnostics): e.g. ["SOI","APP0","DQT",…,"EOI"]. */
export function jpegMarkers(b: Uint8Array): string[] {
  const names: string[] = ["SOI"];
  let p = 2;
  while (p < b.length) {
    while (p < b.length && b[p] === 0xff) p++;
    if (p >= b.length) break;
    const m = b[p]!;
    p++;
    if (m === 0xd9) {
      names.push("EOI");
      break;
    }
    if (m >= 0xd0 && m <= 0xd7) continue;
    const len = (b[p]! << 8) | b[p + 1]!;
    names.push(m >= 0xe0 && m <= 0xef ? `APP${m - 0xe0}` : m === 0xfe ? "COM" : m === 0xda ? "SOS" : m === 0xdb ? "DQT" : m === 0xc4 ? "DHT" : SOF_MARKERS.has(m) ? "SOF" : `M${m.toString(16)}`);
    p += len;
    if (m === 0xda) {
      while (p < b.length && !(b[p] === 0xff && b[p + 1] !== 0x00 && !(b[p + 1]! >= 0xd0 && b[p + 1]! <= 0xd7) && b[p + 1] !== 0xff)) p++;
    }
  }
  return names;
}

// ─── PNG ────────────────────────────────────────────────────────────

const PNG_DROP = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);

function u32be(b: Uint8Array, at: number): number {
  return ((b[at]! << 24) >>> 0) + (b[at + 1]! << 16) + (b[at + 2]! << 8) + b[at + 3]!;
}

export function pngChunks(b: Uint8Array): { type: string; at: number; len: number }[] {
  const chunks: { type: string; at: number; len: number }[] = [];
  let p = 8;
  while (p < b.length) {
    if (p + 12 > b.length) throw new ImageFormatError("chunk header truncated");
    const len = u32be(b, p);
    const type = ascii(b, p + 4, 4);
    if (!/^[A-Za-z]{4}$/.test(type)) throw new ImageFormatError("bad chunk type");
    if (p + 12 + len > b.length) throw new ImageFormatError("chunk length out of range");
    chunks.push({ type, at: p, len });
    p += 12 + len;
    if (type === "IEND") break;
  }
  return chunks;
}

export function stripPng(b: Uint8Array): StrippedImage {
  const chunks = pngChunks(b);
  const first = chunks[0];
  if (!first || first.type !== "IHDR" || first.len < 8) throw new ImageFormatError("missing IHDR");
  if (!chunks.some((c) => c.type === "IDAT")) throw new ImageFormatError("no image data (IDAT)");
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  for (const c of chunks) if (!PNG_DROP.has(c.type)) parts.push(b.subarray(c.at, c.at + 12 + c.len));
  if (chunks[chunks.length - 1]!.type !== "IEND") {
    parts.push(new Uint8Array([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]));
  }
  return { bytes: concat(parts), width: u32be(b, first.at + 8) || null, height: u32be(b, first.at + 12) || null };
}

// ─── WebP ───────────────────────────────────────────────────────────

const WEBP_DROP = new Set(["EXIF", "XMP "]);
const VP8X_FLAG_EXIF = 0x08;
const VP8X_FLAG_XMP = 0x04;

function u32le(b: Uint8Array, at: number): number {
  return (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;
}
function u24le(b: Uint8Array, at: number): number {
  return b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
}

export function webpChunks(b: Uint8Array): { type: string; at: number; len: number }[] {
  const chunks: { type: string; at: number; len: number }[] = [];
  const riffEnd = Math.min(b.length, 8 + u32le(b, 4));
  let p = 12;
  while (p + 8 <= riffEnd) {
    const type = ascii(b, p, 4);
    const len = u32le(b, p + 4);
    if (p + 8 + len > b.length) throw new ImageFormatError("chunk length out of range");
    chunks.push({ type, at: p, len });
    p += 8 + len + (len & 1);
  }
  return chunks;
}

function webpSize(b: Uint8Array, chunks: { type: string; at: number; len: number }[]): { width: number | null; height: number | null } {
  for (const c of chunks) {
    const d = c.at + 8;
    if (c.type === "VP8X" && c.len >= 10) return { width: u24le(b, d + 4) + 1, height: u24le(b, d + 7) + 1 };
    if (c.type === "VP8 " && c.len >= 10 && b[d + 3] === 0x9d && b[d + 4] === 0x01 && b[d + 5] === 0x2a) {
      return { width: ((b[d + 6]! | (b[d + 7]! << 8)) & 0x3fff) || null, height: ((b[d + 8]! | (b[d + 9]! << 8)) & 0x3fff) || null };
    }
    if (c.type === "VP8L" && c.len >= 5 && b[d] === 0x2f) {
      const bits = u32le(b, d + 1);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
  }
  return { width: null, height: null };
}

export function stripWebp(b: Uint8Array): StrippedImage {
  const chunks = webpChunks(b);
  if (!chunks.some((c) => c.type === "VP8 " || c.type === "VP8L" || c.type === "ANIM")) {
    throw new ImageFormatError("no image data (VP8/VP8L) found");
  }
  const size = webpSize(b, chunks);
  const parts: Uint8Array[] = [];
  for (const c of chunks) {
    if (WEBP_DROP.has(c.type)) continue;
    const padded = c.len + (c.len & 1);
    const chunk = new Uint8Array(b.subarray(c.at, Math.min(b.length, c.at + 8 + padded)));
    if (chunk.length < 8 + padded) {
      const full = new Uint8Array(8 + padded);
      full.set(chunk);
      parts.push(full);
      continue;
    }
    if (c.type === "VP8X" && c.len >= 1) chunk[8] = chunk[8]! & ~(VP8X_FLAG_EXIF | VP8X_FLAG_XMP);
    parts.push(chunk);
  }
  const body = concat(parts);
  const out = new Uint8Array(12 + body.length);
  out.set(b.subarray(0, 12));
  const riffSize = 4 + body.length;
  out[4] = riffSize & 0xff;
  out[5] = (riffSize >>> 8) & 0xff;
  out[6] = (riffSize >>> 16) & 0xff;
  out[7] = (riffSize >>> 24) & 0xff;
  out.set(body, 12);
  return { bytes: out, width: size.width, height: size.height };
}
