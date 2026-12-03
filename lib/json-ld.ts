/**
 * schema.org JSON-LD for public pages (docs/SEO_ROBOTS_SITEMAP_PLAN.md). Pure and client-safe.
 *
 * Rules:
 * 1. Markup states only what the page shows, from the same data the page renders: search engines
 *    ignore (or penalise) markup that contradicts the page.
 * 2. Every URL in it is absolute, on `siteOrigin()` for our own paths (lib/canonical-host.ts).
 * 3. Rendered only through `jsonLdScript`, which escapes `<` so a value (a seller's item name)
 *    can never close the `<script>` tag.
 * 4. Prices are rupees as a JSON number from `paiseToRupees` (schema.org wants a decimal, never
 *    the paise integer); no `toFixed` (CLAUDE.md, money).
 */
import { paiseToRupees } from "@/lib/currency";

/** The JSON for a `<script type="application/ld+json">`, with `<` escaped so it can't close the tag. */
export function jsonLdScript(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

/** `pathOrUrl` as an absolute URL: already-absolute http(s) URLs pass through, paths join `origin`. */
export function absoluteUrl(origin: string, pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  const base = origin.replace(/\/+$/, "");
  return `${base}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
}

/** ISO 8601 duration for a whole number of seconds: 30 → "PT30S", 95 → "PT1M35S", 60 → "PT1M". */
export function isoDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m === 0) return `PT${s}S`;
  return s === 0 ? `PT${m}M` : `PT${m}M${s}S`;
}

/** An IST calendar day ("2026-11-19") as an ISO 8601 timestamp with its offset. */
export function istDayIso(day: string): string {
  return `${day}T00:00:00+05:30`;
}

/** schema.org `price`: rupees as a number (64900 paise → 649, 31950 → 319.5). */
export function schemaPrice(paise: number): number {
  return paiseToRupees(paise);
}
