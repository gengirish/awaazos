/**
 * The partner welcome email (lib/affiliate.ts rule 13): when a SUPER_ADMIN makes a
 * partner's sign-in link, they can have us email it, with the partner's link and
 * share, to the email saved on the partner. Pure: no database, no mail.
 *
 * 1. **Only to the saved address, confirmed.** The admin sees the full address in a
 *    confirm dialog and the request carries it back (`confirmEmail`); the server
 *    sends only when it still equals `Affiliate.email` (case and spaces ignored),
 *    else 409 `partner_email_changed` and no link is made. Without `confirmEmail`
 *    nothing is sent and the link is only shown, as before.
 * 2. **Refused before anything changes.** No saved email (409 `no_partner_email`) or
 *    an ended partner (409 `affiliate_ended`): checked before the new link voids the
 *    old one.
 * 3. **A failed send keeps the link.** The link is made first and shown either way;
 *    the answer says `emailed: false` so the admin sends it by hand.
 * 4. The link is in the email and the answer only: never in a log.
 */
import { z } from "zod";

import { affiliateTermsText, type AffiliateTerms } from "@/lib/affiliate";
import { BRAND_NAME } from "@/lib/brand";

export function sameEmail(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** The POST body. Empty or `{}` = just make the link (the old behaviour). */
export const partnerLoginLinkSchema = z
  .object({ confirmEmail: z.string().trim().min(3).max(254).optional() })
  .strict();

export const PARTNER_WELCOME_ERROR_TEXT: Record<string, string> = {
  partner_email_changed: "This partner's email changed since the page loaded. Reload the page and check it.",
  no_partner_email: "This partner has no email saved. Add one under Edit details and terms, or copy the link.",
  affiliate_ended: "This partnership has ended, so we don't send a welcome email.",
};

export type PartnerWelcomeInput = {
  partnerName: string;
  terms: AffiliateTerms;
  /** Full URL of their /go/<code> link. */
  partnerLinkUrl: string;
  signInUrl: string;
  expiresOn: string;
  linkDays: number;
  /** They already open /partner from an account: this is a replacement link. */
  hadLogin: boolean;
  termsUrl: string;
  /** PARTNER_TERMS_ACCEPTING is on: the page asks them to accept. */
  termsAccepting: boolean;
};

export type PartnerWelcomeLines = {
  subject: string;
  heading: string;
  intro: string;
  facts: string[];
  signIn: string;
  cta: string;
  terms: string;
  notYou: string;
};

export function partnerWelcomeLines(input: PartnerWelcomeInput): PartnerWelcomeLines {
  const first = !input.hadLogin;
  return {
    subject: first ? `Welcome to the ${BRAND_NAME} partner programme` : `Your new ${BRAND_NAME} partner sign-in link`,
    heading: first ? "Welcome, partner" : "Your new sign-in link",
    intro: first
      ? `You are now an ${BRAND_NAME} partner. When a seller signs up through your link, you earn a share of what their store pays us.`
      : `Here is a new link to sign in to your ${BRAND_NAME} partner page. Any earlier sign-in link no longer works.`,
    facts: [
      `Your link: ${input.partnerLinkUrl}`,
      `Your share: ${affiliateTermsText(input.terms)}`,
    ],
    signIn: `Sign in to your partner page to see your link and QR code, the stores you brought, your earnings and payouts. This link works once, until ${input.expiresOn} (${input.linkDays} days). You can make a new account or use one you already have.`,
    cta: "Open my partner page",
    terms: input.termsAccepting
      ? `Please read the partner terms (${input.termsUrl}) and accept them on your partner page.`
      : `The partner terms are at ${input.termsUrl}.`,
    notYou: `Not expecting this? Ignore the email: nothing happens unless the link is opened. Please don't forward it, because whoever opens it gets your partner page.`,
  };
}
