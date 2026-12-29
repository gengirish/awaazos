/**
 * The partner terms (rule 11 in lib/affiliate.ts): one versioned text, read by the
 * public page (/partner-terms), the partner's acceptance on /partner, the confirmation
 * email and the statement. Pure and client-safe.
 *
 * Rules:
 *
 * 1. **One text, one version.** `PARTNER_TERMS_SECTIONS` is the agreement and
 *    `PARTNER_TERMS_VERSION` names it. Change a word that changes what either side
 *    agrees to → bump the version (a date, YYYY-MM-DD). A partner who accepted an
 *    older version is asked again on /partner; until then their accepted version
 *    stands, and the share of a store already brought never changes.
 * 2. **Acceptance is a record, not a setting.** Accepting writes one
 *    `AffiliateTermsAcceptance` per partner and version (lib/partner-terms-server.ts):
 *    who pressed Accept, when, and the partner's share at that moment. Never deleted,
 *    never edited (only `emailedAt`), and it outlives the partner's login.
 * 3. **The proof leaves our system.** Every acceptance emails the partner the record
 *    and the full text they accepted, so they keep a copy whatever happens to the
 *    account. They can have it sent again, and print or save their statement
 *    (/partner/statement) at any time.
 * 4. **Off until reviewed.** The text is a draft for legal and tax review. Accepting is
 *    possible only while `PARTNER_TERMS_ACCEPTING=1`; the page and the text are
 *    readable either way.
 */

import { AFFILIATE_COOKIE_DAYS, AFFILIATE_HOLD_DAYS, AFFILIATE_PAYOUT_MIN_PAISE, affiliateTermsText, type AffiliateTerms } from "@/lib/affiliate";
import { BRAND_NAME } from "@/lib/brand";
import { BUSINESS_NAME, SUPPORT_EMAIL } from "@/lib/business-contact";
import { TRIAL_DAYS } from "@/lib/constants";
import { formatINR } from "@/lib/currency";

/** Bump on any change to what either side agrees to (rule 1). */
export const PARTNER_TERMS_VERSION = "2026-12-29";
/** Shown as "Last updated" on the page. */
export const PARTNER_TERMS_UPDATED = "29 December 2026";
export const PARTNER_TERMS_PATH = "/partner-terms";
export const PARTNER_STATEMENT_PATH = "/partner/statement";

export type PartnerTermsSection = { id: string; title: string; points: readonly string[] };

const payoutMin = formatINR(AFFILIATE_PAYOUT_MIN_PAISE);

export const PARTNER_TERMS_SECTIONS: readonly PartnerTermsSection[] = [
  {
    id: "who",
    title: "Who this agreement is between",
    points: [
      `These terms are between ${BUSINESS_NAME}, which runs ${BRAND_NAME} ("we"), and you, a person we have invited to the ${BRAND_NAME} partner programme ("you").`,
      `You are an independent referral partner. This is not employment, agency, franchise, joint venture or a partnership in the legal sense: you can't sign anything or make promises on our behalf, and we don't share profits or losses with you beyond the commission below.`,
      "You must be 18 or older, live in India and be paid in rupees to an Indian bank account or UPI ID.",
    ],
  },
  {
    id: "stores",
    title: "Which stores are yours",
    points: [
      `We give you a personal link. A seller who opens it and creates a ${BRAND_NAME} store within ${AFFILIATE_COOKIE_DAYS} days is recorded as yours at sign-up. That record is permanent: it is never moved to someone else.`,
      "Each store has one source. If the seller also opened another partner's link or a store's referral link, the link opened last counts.",
      "A store you open for yourself, or one where you are on the staff, is not counted as yours. Stores we set up ourselves (for example a demo store a seller later claims) are not counted either.",
    ],
  },
  {
    id: "earnings",
    title: "What you earn",
    points: [
      `You earn a share of every subscription payment a store you brought makes to us, excluding GST, from its first payment. Your share is shown on your partner page and in the confirmation email we send when you accept these terms (for example, "10% for as long as the store pays").`,
      "The share is fixed for each store on the day it signs up. If we change your share later, the change applies only to stores that sign up after it, never to stores you have already brought.",
      `Sign-ups and free trials earn nothing; only money a store actually pays counts. Sellers get the usual ${TRIAL_DAYS}-day free trial. A payment that is refunded earns nothing, and a refund after we have paid you is taken off your next payout.`,
    ],
  },
  {
    id: "payouts",
    title: "When and how we pay",
    points: [
      `Earnings become payable ${AFFILIATE_HOLD_DAYS} days after each payment, in case it is refunded.`,
      `We pay balances of ${payoutMin} or more by UPI or bank transfer; smaller balances carry over to the next payout. Each payout is recorded with the amount, any tax deducted and our transfer reference, and shows on your partner page and statement.`,
      "Where the law requires us to deduct tax (TDS) we will do so, ask for your PAN, and show the deduction on the payout. If you are registered for GST, tell us and invoice the commission with GST.",
    ],
  },
  {
    id: "conduct",
    title: "How you promote us",
    points: [
      `Don't run paid search ads on the ${BRAND_NAME} name, and don't pose as ${BRAND_NAME} or our staff.`,
      "Don't post your link in groups or channels you are not a member of, and don't send messages people haven't agreed to receive.",
      "Promise only what our website says we offer today, at the prices it shows.",
    ],
  },
  {
    id: "records",
    title: "Your records",
    points: [
      "We keep a record of the stores you brought, what you earned, every payout and your acceptance of these terms. We never delete these records, including if the programme or your access ends.",
      "You can see them on your partner page and print or save a statement at any time. When you accept these terms we email you a copy of what you accepted.",
    ],
  },
  {
    id: "ending",
    title: "Ending the arrangement",
    points: [
      `Either of us can end it at any time by email (ours is ${SUPPORT_EMAIL}).`,
      "When it ends, your link stops counting new sign-ups. Stores you already brought keep earning for you on their terms, and we pay everything you have earned, as above. We email you a final statement.",
      "If you break the conduct rules above, we may end the arrangement and stop paying on stores brought in breach of them. We will tell you why by email.",
    ],
  },
  {
    id: "changes",
    title: "Changes to these terms",
    points: [
      "If we change these terms we publish a new version on this page and ask you to accept it on your partner page. Until you accept it, the version you accepted stays in force.",
      "Your share for stores you have already brought never changes because of a new version.",
    ],
  },
  {
    id: "data",
    title: "Your details",
    points: [
      "We keep your name, email, phone number and, when payouts need them, your PAN and payout details, only to run the programme and pay you. We never show the store owners' contact details or orders to you, or yours to them.",
      `Questions about these terms or a payout: write to ${SUPPORT_EMAIL}.`,
    ],
  },
];

/** Rule 4: accepting is on only when the flag is exactly "1". */
export function partnerTermsAccepting(flag: string | undefined): boolean {
  return flag === "1";
}

/** "YYYY-MM-DD", what PARTNER_TERMS_VERSION must look like. */
export function isPartnerTermsVersion(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
}

/** Has this partner accepted the current version? */
export function hasAcceptedCurrentTerms(acceptedVersion: string | null | undefined): boolean {
  return acceptedVersion === PARTNER_TERMS_VERSION;
}

/** The whole text as plain lines (the email body; one line per point, under its heading). */
export function partnerTermsPlainText(): string[] {
  return PARTNER_TERMS_SECTIONS.flatMap((s, i) => [`${i + 1}. ${s.title}`, ...s.points.map((p) => `- ${p}`), ""]);
}

export type PartnerConfirmation = {
  partnerName: string;
  code: string;
  version: string;
  acceptedAt: Date;
  terms: AffiliateTerms;
};

/** The facts the confirmation email and the statement restate. */
export function partnerConfirmationFacts(c: PartnerConfirmation, formatDate: (d: Date) => string): string[] {
  return [
    `Partner: ${c.partnerName}`,
    `Partner code: ${c.code}`,
    `Terms version: ${c.version}, accepted on ${formatDate(c.acceptedAt)}`,
    `Your share for new stores: ${affiliateTermsText(c.terms)} (of what each store pays us, excluding GST, from its first payment)`,
  ];
}
