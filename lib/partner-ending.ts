/**
 * Ending a partner's arrangement (rule 12 in lib/affiliate.ts; the promise is the
 * "Ending the arrangement" section of lib/partner-terms.ts). Pure: wording, the
 * request schema and the final statement's lines. Database side in
 * lib/partner-ending-server.ts.
 *
 * 1. **Final.** One `AffiliateEnding` per partner, never deleted or cleared. An
 *    ended partner's link stays stopped (the Stop switch can't resume it); to work
 *    with them again, make a new partner code.
 * 2. **Recorded by us.** The terms say either side ends it by email, so a platform
 *    SUPER_ADMIN records it on /admin/affiliates, typing the partner's code to
 *    confirm. There is no button on /partner.
 * 3. **Only the link stops.** Stores already brought keep earning on their own
 *    terms, and payable and held money is still paid (rules 5–8). A conduct ending
 *    records and emails the reason; it does not stop any store's earnings (voiding
 *    a store brought in breach is a separate, later action).
 * 4. **A snapshot and a final statement.** The ending stores the balance at that
 *    moment, and the partner is emailed a final statement (HTML + text) with it, to
 *    their linked account's address or else the partner's own email. No address →
 *    still recorded; the admin card says so. The admin can send it again.
 */
import { z } from "zod";

import { affiliateTermsText, type AffiliateTerms } from "@/lib/affiliate";
import { BRAND_NAME } from "@/lib/brand";
import { SUPPORT_EMAIL } from "@/lib/business-contact";
import { formatINR } from "@/lib/currency";

export const PARTNER_ENDED_BY = ["partner_asked", "our_decision", "conduct"] as const;
export type PartnerEndedBy = (typeof PARTNER_ENDED_BY)[number];

export const PARTNER_END_REASON_MIN = 10;
export const PARTNER_END_REASON_MAX = 500;

/** What the admin form calls each choice. */
export const PARTNER_ENDED_BY_ADMIN_LABEL: Record<PartnerEndedBy, string> = {
  partner_asked: "The partner asked to end it",
  our_decision: "We are ending it",
  conduct: "We are ending it: the conduct rules were broken",
};

/** How the admin card records it afterwards. */
export const PARTNER_ENDED_BY_ADMIN_RECORD: Record<PartnerEndedBy, string> = {
  partner_asked: "the partner asked to end it",
  our_decision: "we ended it",
  conduct: "we ended it for breaking the conduct rules",
};

/** How the partner's statement and email say who ended it. */
export const PARTNER_ENDED_BY_PARTNER_TEXT: Record<PartnerEndedBy, string> = {
  partner_asked: "you asked to end it",
  our_decision: `${BRAND_NAME} ended it`,
  conduct: `${BRAND_NAME} ended it because the partner conduct rules were broken`,
};

export function isPartnerEndedBy(v: unknown): v is PartnerEndedBy {
  return typeof v === "string" && (PARTNER_ENDED_BY as readonly string[]).includes(v);
}

export const PARTNER_END_FIELD_TEXT = {
  endedBy: "Pick who is ending it.",
  reasonEmpty: `Write why, in at least ${PARTNER_END_REASON_MIN} characters. The partner gets this in the email.`,
  reasonLong: `Keep the reason under ${PARTNER_END_REASON_MAX} characters.`,
  confirmCode: "Type the partner's code exactly to confirm.",
} as const;

/** `POST /api/admin/affiliates/[id]/end`. The code check against the row happens on the server. */
export const partnerEndSchema = z
  .object({
    endedBy: z.enum(PARTNER_ENDED_BY, { error: PARTNER_END_FIELD_TEXT.endedBy }),
    reason: z
      .string()
      .trim()
      .max(PARTNER_END_REASON_MAX, PARTNER_END_FIELD_TEXT.reasonLong)
      .optional()
      .transform((v) => (v ? v : null)),
    confirmCode: z
      .string({ error: PARTNER_END_FIELD_TEXT.confirmCode })
      .trim()
      .min(1, PARTNER_END_FIELD_TEXT.confirmCode)
      .transform((v) => v.toLowerCase()),
  })
  .refine((v) => v.endedBy !== "conduct" || (v.reason?.length ?? 0) >= PARTNER_END_REASON_MIN, {
    message: PARTNER_END_FIELD_TEXT.reasonEmpty,
    path: ["reason"],
  });
export type PartnerEndInput = z.output<typeof partnerEndSchema>;

export const PARTNER_END_FIELDS = ["endedBy", "reason", "confirmCode"] as const;
export type PartnerEndField = (typeof PARTNER_END_FIELDS)[number];

/** The money at the moment it ended (AffiliateEnding columns). */
export type PartnerEndingSnapshot = {
  earnedPaise: number;
  heldPaise: number;
  paidPaise: number;
  payablePaise: number;
  storeCount: number;
  payingStores: number;
};

export type FinalStatementStore = { name: string; signedUpAt: Date; firstPaidAt: Date | null; terms: AffiliateTerms };
export type FinalStatementPayout = { paidAt: Date; grossPaise: number; tdsPaise: number; netPaise: number; reference: string };

export type FinalStatementInput = {
  partnerName: string;
  code: string;
  endedAt: Date;
  endedBy: PartnerEndedBy;
  /** Emailed only for a conduct ending (rule 3). */
  reason: string | null;
  snapshot: PartnerEndingSnapshot;
  stores: readonly FinalStatementStore[];
  payouts: readonly FinalStatementPayout[];
};

export type FinalStatementLines = {
  intro: string;
  facts: string[];
  money: string[];
  afterwards: string[];
  stores: string[];
  payouts: string[];
};

/**
 * Every line of the final statement email, shared by its text and HTML bodies.
 * Amounts come from the snapshot, so a resend says exactly what the first send did.
 */
export function finalStatementLines(input: FinalStatementInput, formatDate: (d: Date) => string): FinalStatementLines {
  const s = input.snapshot;
  const facts = [
    `Partner: ${input.partnerName}`,
    `Partner code: ${input.code}`,
    `Ended on: ${formatDate(input.endedAt)} (${PARTNER_ENDED_BY_PARTNER_TEXT[input.endedBy]})`,
  ];
  if (input.endedBy === "conduct" && input.reason) facts.push(`Why: ${input.reason}`);
  const money = [
    `Stores you brought: ${s.storeCount} (${s.payingStores} paying)`,
    `Earned so far: ${formatINR(s.earnedPaise)}`,
    `Of that, still in the hold: ${formatINR(s.heldPaise)}`,
    `Paid to you (settled, before TDS): ${formatINR(s.paidPaise)}`,
    `Payable now: ${formatINR(Math.max(0, s.payablePaise))}`,
  ];
  const keepEarning =
    input.endedBy === "conduct"
      ? "Stores you already brought keep earning for you on their own terms, unless we tell you separately that a store was brought in breach of the conduct rules."
      : "Stores you already brought keep earning for you on their own terms.";
  const afterwards = [
    "From this date your link no longer counts new sign-ups.",
    keepEarning,
    "We will pay what is payable now, and money in the hold once it becomes payable, as the partner terms say. Your partner page keeps showing your stores, earnings and payouts.",
    `Questions about this statement: write to ${SUPPORT_EMAIL}.`,
  ];
  const stores = input.stores.map(
    (st) =>
      `${st.name}: signed up ${formatDate(st.signedUpAt)}, ${
        st.firstPaidAt ? `first paid ${formatDate(st.firstPaidAt)}` : "not paid yet"
      }, ${affiliateTermsText(st.terms)}`,
  );
  const payouts = input.payouts.map(
    (p) =>
      `${formatDate(p.paidAt)}: settled ${formatINR(p.grossPaise)}, TDS ${formatINR(p.tdsPaise)}, sent ${formatINR(p.netPaise)} (ref ${p.reference})`,
  );
  return {
    intro: `Your ${BRAND_NAME} partner arrangement has ended. Keep this email: it is your final statement and your record of what you earned.`,
    facts,
    money,
    afterwards,
    stores,
    payouts,
  };
}

/** What the admin forms say for the ending's error codes. */
export const PARTNER_END_ERROR_TEXT: Record<string, string> = {
  affiliate_already_ended: "This partnership has already ended. Reload the page.",
  affiliate_ended: "This partnership has ended, so its link can't count sign-ups again. Make a new partner code instead.",
  confirm_code_mismatch: "That isn't this partner's code. Type it exactly as shown.",
  not_ended: "This partnership hasn't ended. Reload the page.",
};
