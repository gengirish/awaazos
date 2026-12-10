/**
 * Anti-hallucination checks shared by extraction and instructions: a price, phone number or
 * handle the model says it read from TEXT must actually occur in that text. Pure.
 */
import { rupeesToPaise } from "@/lib/currency";
import { normaliseIndianMobile } from "@/lib/phone";
import { MENU_MAX_PRICE_PAISE } from "@/lib/zod-menu";

/** First code point of each Unicode decimal-digit block used in India (Devanagari … Malayalam). */
const DIGIT_ZEROS = [0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6, 0x0c66, 0x0ce6, 0x0d66];

/** Indian-script digits → ASCII; other characters unchanged. */
export function asciiDigits(s: string): string {
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    const zero = DIGIT_ZEROS.find((z) => c >= z && c <= z + 9);
    out += zero === undefined ? ch : String(c - zero);
  }
  return out;
}

/** Every number written in the text, as paise ("₹1,200" / "1200/-" / "12.50" …). */
export function amountsInText(text: string): Set<number> {
  const s = asciiDigits(text).replace(/(?<=\d),(?=\d)/g, "");
  const out = new Set<number>();
  for (const m of s.matchAll(/\d+(?:\.\d{1,2})?/g)) {
    const n = Number(m[0]);
    if (!Number.isFinite(n)) continue;
    try {
      out.add(rupeesToPaise(n));
    } catch {
      // more than 2 decimals or not finite: not a price
    }
  }
  return out;
}

/**
 * Rupees as the model read them → paise, or null when not a sane selling price
 * (≤ 0, more than 2 decimals, above ₹1,00,000). Same ceiling as the voice menu builder.
 */
export function rupeesToPricePaise(rupees: unknown): number | null {
  const n = typeof rupees === "string" ? Number(rupees.replace(/[₹,\s]|rs\.?|\/-/gi, "")) : rupees;
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  let paise: number;
  try {
    paise = rupeesToPaise(n);
  } catch {
    return null;
  }
  return paise > 0 && paise <= MENU_MAX_PRICE_PAISE ? paise : null;
}

const INDIAN_MOBILE = /^\+91[6-9]\d{9}$/;

/** Anything phone-like → E.164 Indian mobile, or null when it is not one. */
export function toIndianMobile(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const e164 = normaliseIndianMobile(asciiDigits(raw));
  return INDIAN_MOBILE.test(e164) ? e164 : null;
}

/** Does the text contain this mobile's 10 national digits (ignoring spaces, dashes, +91)? */
export function phoneInText(e164: string, text: string): boolean {
  const national = e164.slice(-10);
  return asciiDigits(text).replace(/\D/g, "").includes(national);
}

export function handleInText(handle: string, text: string): boolean {
  return text.toLowerCase().includes(handle.toLowerCase());
}

/** Plain single-line text, control characters removed, capped. Empty → null. */
export function cleanText(raw: unknown, max: number): string | null {
  if (typeof raw !== "string") return null;
  const s = raw
    .normalize("NFC")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return null;
  return s.length > max ? s.slice(0, max).trim() : s;
}

export function clamp01(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
}
