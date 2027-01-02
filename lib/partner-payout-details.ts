/**
 * A partner's payout details (rule 14 in lib/affiliate.ts). Pure and client-safe;
 * database side in lib/partner-payout-details-server.ts.
 *
 * Rules:
 *
 * 1. **The partner enters them**, on /partner (`PUT /api/partner/payout-details`),
 *    never an admin: they are the person the data is about, and nothing is copied
 *    from a chat. Two parts, each saved on its own: where we pay them (a UPI ID, or
 *    a bank account: holder, number typed twice, IFSC) and tax details (PAN with the
 *    name on it, optional GSTIN). PAN is optional until TDS applies (decided
 *    2027-01-02): the terms ask for it only "where the law requires".
 * 2. **Encrypted at rest** (lib/secret-box.ts with PARTNER_DETAILS_ENCRYPTION_KEY, a
 *    key of its own so one leak doesn't expose sellers' Razorpay secrets too). The
 *    UPI ID or account number and the PAN are encrypted with AAD bound to the
 *    partner and field (`payoutDetailsAad`), so a value copied onto another row or
 *    column won't decrypt. Only masked copies are plain (`maskUpiId`,
 *    `maskAccountNumber`, `panLast4`). In their own table, so no partner select
 *    reads them by accident. Never logged, never in an error body or Sentry.
 * 3. **Masked everywhere but one place.** /partner and the admin card show masks.
 *    A SUPER_ADMIN sees the full values only by "Show payout details"
 *    (`POST /api/admin/affiliates/[id]/payout-details/reveal`), which first writes an
 *    `AffiliatePayoutDetailsReveal` (who and when, never the values).
 * 4. **A changed account is the fraud risk.** Every save emails the partner's
 *    sign-in address (masked values, "Not you?"), after the commit; a failed email
 *    never undoes the save. Replacing an existing pay-to account sets
 *    `accountChangedAt`, and for PAYOUT_DETAILS_CHANGE_WARN_DAYS the payout form
 *    warns to confirm with the partner before paying (`recentlyChanged`). It warns,
 *    it doesn't block (decided 2027-01-02).
 * 5. **The payout form shows what's on file** (the pay-to method pre-fills its
 *    method, PAN yes or no, paid this financial year) and warns with no pay-to
 *    account. It never blocks, and TDS stays a number the admin types: the rate
 *    and threshold wait on the CA (docs/AFFILIATE_PROGRAM_PLAN.md).
 * 6. **Retention.** Archiving a partner deletes the pay-to account (the row keeps
 *    `accountRemovedAt`); the PAN, its name and the GSTIN stay for the tax-record
 *    period, as the partner terms say. Deleting the login keeps them too (they hang
 *    off the partner, not the account).
 */
import { z } from "zod";

import { GSTIN_PATTERN } from "@/lib/receipt";
import { UPI_ID_FORMAT_MESSAGE, UPI_ID_PATTERN } from "@/lib/upi";

export const PAYOUT_DETAILS_CHANGE_WARN_DAYS = 7;
export const PAYOUT_NAME_MAX = 100;

export const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
export const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const ACCOUNT_NUMBER_PATTERN = /^[0-9]{9,18}$/;

export const PAY_TO_METHODS = ["upi", "bank"] as const;
export type PayToMethod = (typeof PAY_TO_METHODS)[number];

export const PAY_TO_METHOD_LABEL: Record<PayToMethod, string> = { upi: "UPI", bank: "Bank account" };

/** Spaces and dashes people type inside numbers and codes. */
const compact = (s: string) => s.replace(/[\s-]/g, "");

const name = z
  .string()
  .trim()
  .min(2, "Enter the name")
  .max(PAYOUT_NAME_MAX, `At most ${PAYOUT_NAME_MAX} characters`);

export const payToSchema = z.discriminatedUnion("method", [
  z
    .object({
      method: z.literal("upi"),
      upiId: z.string().trim().max(320).regex(UPI_ID_PATTERN, UPI_ID_FORMAT_MESSAGE),
    })
    .strict(),
  z
    .object({
      method: z.literal("bank"),
      holderName: name,
      accountNumber: z
        .string()
        .transform(compact)
        .pipe(z.string().regex(ACCOUNT_NUMBER_PATTERN, "An account number is 9 to 18 digits")),
      accountNumberConfirm: z.string().transform(compact),
      ifsc: z
        .string()
        .transform((s) => compact(s).toUpperCase())
        .pipe(z.string().regex(IFSC_PATTERN, "An IFSC is 11 characters, like HDFC0001234")),
    })
    .strict()
    .superRefine((v, ctx) => {
      if (v.accountNumberConfirm !== v.accountNumber) {
        ctx.addIssue({ code: "custom", path: ["accountNumberConfirm"], message: "The two account numbers don't match" });
      }
    }),
]);
export type PayToInput = z.infer<typeof payToSchema>;

export const taxSchema = z
  .object({
    pan: z
      .string()
      .transform((s) => compact(s).toUpperCase())
      .pipe(z.string().regex(PAN_PATTERN, "A PAN is 10 characters, like ABCDE1234F")),
    panName: name,
    gstin: z
      .string()
      .transform((s) => compact(s).toUpperCase())
      .pipe(z.union([z.literal(""), z.string().regex(GSTIN_PATTERN, "That doesn't look like a GSTIN")]))
      .optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    // A GSTIN carries its holder's PAN in characters 3 to 12.
    if (v.gstin && v.gstin.slice(2, 12) !== v.pan) {
      ctx.addIssue({ code: "custom", path: ["gstin"], message: "This GSTIN is for a different PAN" });
    }
  });
export type TaxInput = z.infer<typeof taxSchema>;

/** `PUT /api/partner/payout-details`: either part, or both; a part left out is unchanged. */
export const payoutDetailsBodySchema = z
  .object({ payTo: payToSchema.optional(), tax: taxSchema.optional() })
  .strict()
  .refine((v) => v.payTo !== undefined || v.tax !== undefined, "Nothing to save");

/** `a•••@okhdfc`: the first character of the handle and the provider. */
export function maskUpiId(upiId: string): string {
  const at = upiId.lastIndexOf("@");
  const handle = at > 0 ? upiId.slice(0, at) : upiId;
  const provider = at > 0 ? upiId.slice(at) : "";
  return `${handle.slice(0, 1)}•••${provider}`;
}

/** `••••1234`. */
export function maskAccountNumber(accountNumber: string): string {
  return `••••${accountNumber.slice(-4)}`;
}

export function panLast4(pan: string): string {
  return pan.slice(-4);
}

/** `••••••234F`, from the stored last four. */
export function maskedPan(last4: string): string {
  return `••••••${last4}`;
}

/** AAD for one encrypted field: a box from another partner or column won't open. */
export function payoutDetailsAad(affiliateId: string, field: "account" | "pan"): string {
  return `affiliate:${affiliateId}:payout-details:${field}`;
}

/** The pay-to account was replaced within the warning window. */
export function recentlyChanged(changedAt: Date | null, now: Date): boolean {
  if (!changedAt) return false;
  return now.getTime() - changedAt.getTime() < PAYOUT_DETAILS_CHANGE_WARN_DAYS * 24 * 60 * 60 * 1000;
}

const IST_OFFSET_MS = 330 * 60 * 1000;

/** India's financial year (1 April to 31 March, IST) that `now` falls in. */
export function indianFinancialYear(now: Date): { start: Date; end: Date; label: string } {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const startYear = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  const start = new Date(Date.UTC(startYear, 3, 1) - IST_OFFSET_MS);
  const end = new Date(Date.UTC(startYear + 1, 3, 1) - IST_OFFSET_MS);
  return { start, end, label: `${startYear}–${String((startYear + 1) % 100).padStart(2, "0")}` };
}

/** Σ gross of payouts paid inside the financial year `now` falls in. */
export function paidThisFinancialYear(payouts: { grossPaise: number; paidAt: Date }[], now: Date): number {
  const { start, end } = indianFinancialYear(now);
  return payouts.reduce((sum, p) => (p.paidAt >= start && p.paidAt < end ? sum + p.grossPaise : sum), 0);
}

/** What /partner and the admin card show: masks and plain, non-secret fields only. */
export type PayoutDetailsView = {
  payTo:
    | { method: "upi"; masked: string }
    | { method: "bank"; masked: string; holderName: string; ifsc: string }
    | null;
  accountChangedAt: Date | null;
  accountRemovedAt: Date | null;
  tax: { panMasked: string; panName: string; gstin: string | null } | null;
  updatedAt: Date;
};

/** The columns a view is built from; never the encrypted ones. */
export const payoutDetailsViewSelect = {
  method: true,
  accountMasked: true,
  holderName: true,
  ifsc: true,
  accountChangedAt: true,
  accountRemovedAt: true,
  panLast4: true,
  panName: true,
  gstin: true,
  updatedAt: true,
} as const;

type ViewRow = {
  method: string | null;
  accountMasked: string | null;
  holderName: string | null;
  ifsc: string | null;
  accountChangedAt: Date | null;
  accountRemovedAt: Date | null;
  panLast4: string | null;
  panName: string | null;
  gstin: string | null;
  updatedAt: Date;
};

export function payoutDetailsView(row: ViewRow | null): PayoutDetailsView | null {
  if (!row) return null;
  let payTo: PayoutDetailsView["payTo"] = null;
  if (row.method === "upi" && row.accountMasked) payTo = { method: "upi", masked: row.accountMasked };
  else if (row.method === "bank" && row.accountMasked) {
    payTo = { method: "bank", masked: row.accountMasked, holderName: row.holderName ?? "", ifsc: row.ifsc ?? "" };
  }
  return {
    payTo,
    accountChangedAt: row.accountChangedAt,
    accountRemovedAt: row.accountRemovedAt,
    tax: row.panLast4 ? { panMasked: maskedPan(row.panLast4), panName: row.panName ?? "", gstin: row.gstin } : null,
    updatedAt: row.updatedAt,
  };
}

/** One line for the payout form and the email: "UPI a•••@okhdfc" / "Bank account ••••1234 (HDFC0001234)". */
export function payToLine(payTo: NonNullable<PayoutDetailsView["payTo"]>): string {
  return payTo.method === "upi" ? `UPI ${payTo.masked}` : `Bank account ${payTo.masked} (${payTo.ifsc})`;
}

/** The recorded-payout method that matches a pay-to account, to pre-fill the form. */
export function payoutMethodFor(payTo: PayoutDetailsView["payTo"]): "upi" | "imps" {
  return payTo?.method === "bank" ? "imps" : "upi";
}

export type PayoutDetailsChangedLines = {
  subject: string;
  heading: string;
  intro: string;
  facts: string[];
  notYou: string;
};

/** The "your payout details changed" email, from masked values only. */
export function payoutDetailsChangedLines(input: {
  payTo: PayoutDetailsView["payTo"] | undefined;
  tax: PayoutDetailsView["tax"] | undefined;
  supportEmail: string;
}): PayoutDetailsChangedLines {
  const facts: string[] = [];
  if (input.payTo) facts.push(`We now pay you to: ${payToLine(input.payTo)}`);
  if (input.tax) {
    facts.push(`PAN: ${input.tax.panMasked} (${input.tax.panName})`);
    facts.push(input.tax.gstin ? `GSTIN: ${input.tax.gstin}` : "GSTIN: none");
  }
  return {
    subject: "Your partner payout details changed",
    heading: "Your payout details changed",
    intro: "Someone signed in to your partner page just saved these payout details:",
    facts,
    notYou: `Not you? Write to ${input.supportEmail} straight away, so we check with you before we pay. Don't send your full account number or PAN by email.`,
  };
}

export const PAYOUT_DETAILS_ERROR_TEXT: Record<string, string> = {
  payout_details_unavailable: "Payout details can't be saved right now. Please try again later.",
  not_found: "We couldn't find your partner account.",
};
