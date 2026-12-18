/**
 * Which Terms and Privacy Policy a seller agreed to, and when (`User.legalAcceptedAt` /
 * `legalVersion`), so we can show it (DPDP Act s. 6(10)). The version is the "Last updated" day of
 * both pages, from `LEGAL_LAST_UPDATED`: changing a page changes what new agreements record.
 * What they agree to is in lib/legal-consent.ts. Imported by routes only (lib/sitemap.ts brings the
 * Reel list with it, which the forms don't need).
 */
import { LEGAL_LAST_UPDATED } from "@/lib/sitemap";

export const LEGAL_VERSION = `terms ${LEGAL_LAST_UPDATED["/legal/terms"]}; privacy ${LEGAL_LAST_UPDATED["/legal/privacy"]}`;

/** The two `User` columns to write wherever a seller agrees (sign-up, /try keep, claim link). */
export function legalAcceptance(now: Date = new Date()): { legalAcceptedAt: Date; legalVersion: string } {
  return { legalAcceptedAt: now, legalVersion: LEGAL_VERSION };
}
