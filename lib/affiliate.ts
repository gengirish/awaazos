/**
 * Partners (affiliates): people who don't sell on AwaazDo but bring sellers, for
 * a cash share of what those stores pay. Pure and client-safe. Database side in
 * lib/affiliate-server.ts; plan in docs/AFFILIATE_PROGRAM_PLAN.md.
 *
 * Rules:
 *
 * 1. **The link.** `/go/<code>` sets the `awz_via` cookie (code + when it was
 *    opened, AFFILIATE_COOKIE_DAYS) and redirects to the landing page or a safe
 *    `to` path. It reads no database: the code is checked at sign-up, so a click
 *    never wakes Neon. No clicks are counted.
 * 2. **Attribution, once.** `POST /api/auth/register` attributes the new store to
 *    the partner whose code is in the cookie when the partner exists, has not
 *    been stopped and is not the person signing up (`isSelfReferral`). It writes
 *    one `AffiliateReferral` (unique on the store, never changed) and gives the
 *    store the referral trial (`REFERRED_TRIAL_DAYS`). A store claimed from a demo
 *    never passes through sign-up, so it stays its intern's.
 * 3. **One source per store.** When the browser also carries a store's `?ref=`
 *    code, the link opened last wins (`pickSignUpSource`), so a store is either a
 *    store referral (free months) or a partner's (cash), never both.
 * 4. **Configurable terms.** Each partner has a share (`shareBps`, up to
 *    AFFILIATE_MAX_SHARE_BPS) and a duration in months from the store's first
 *    charge (`shareMonths`, 1 to AFFILIATE_MAX_MONTHS, or null for as long as the
 *    store pays). Both are copied onto the `AffiliateReferral` at sign-up: a later
 *    change applies to stores that sign up after it, never to past earnings.
 * 5. **Paid on money in only**, derived on read (`storeEarnings` in
 *    lib/sales-earnings.ts): the share of each `subscription.charged` amount ex-GST
 *    inside the store's window, net of referral free-month refunds.
 * 6. **Payable** = earned on charges at least AFFILIATE_HOLD_DAYS old − Σ payouts
 *    (`affiliateBalance`). It can go negative (a store deleted after a payout);
 *    that carries into the next payout. The hold is a comparison on read: no timer.
 * 7. **Payouts are recorded by hand** (`AffiliatePayout`: gross, TDS, net, our own
 *    transfer reference). Nothing here moves money.
 */
import { z } from "zod";

import { parseRupeesInput } from "@/lib/cash-tender";
import { isSelfReferral } from "@/lib/referral";

export { isSelfReferral };

export const AFFILIATE_DEFAULT_SHARE_BPS = 2000;
export const AFFILIATE_DEFAULT_MONTHS = 12;
export const AFFILIATE_MAX_SHARE_BPS = 5000;
export const AFFILIATE_MAX_MONTHS = 60;
export const AFFILIATE_HOLD_DAYS = 30;
export const AFFILIATE_PAYOUT_MIN_PAISE = 50_000;

export const AFFILIATE_COOKIE = "awz_via";
export const AFFILIATE_COOKIE_DAYS = 30;

export const AFFILIATE_NAME_MAX = 80;
export const AFFILIATE_NOTE_MAX = 280;
export const AFFILIATE_CODE_MIN = 3;
export const AFFILIATE_CODE_MAX = 40;

const DAY_MS = 24 * 60 * 60 * 1000;

// ─── Codes and the link ────────────────────────────────────────────────

const CODE_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** A partner code as typed or carried in a cookie → the code, or null when it can't be one. */
export function parseAffiliateCode(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const code = raw.trim().toLowerCase();
  if (code.length < AFFILIATE_CODE_MIN || code.length > AFFILIATE_CODE_MAX) return null;
  if (!CODE_RE.test(code) || code.includes("--")) return null;
  return code;
}

/** A name → a suggested code ("Priya's Kitchen Club" → "priyas-kitchen-club"). May be too short to use. */
export function suggestAffiliateCode(name: string): string {
  return name
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, AFFILIATE_CODE_MAX)
    .replace(/-+$/, "");
}

export function affiliateLinkPath(code: string): string {
  return `/go/${encodeURIComponent(code)}`;
}

/** `awz_via` value: `<code>.<opened at, ms>`. Codes have no dots. */
export function encodeViaCookie(code: string, now: number): string {
  return `${code}.${now}`;
}

/** The code and open time in an `awz_via` value, or null when malformed, from the future or expired. */
export function decodeViaCookie(raw: string | null | undefined, now: number): { code: string; at: number } | null {
  if (typeof raw !== "string") return null;
  const dot = raw.lastIndexOf(".");
  if (dot <= 0) return null;
  const code = parseAffiliateCode(raw.slice(0, dot));
  const atText = raw.slice(dot + 1);
  if (!code || !/^\d{1,15}$/.test(atText)) return null;
  const at = Number(atText);
  if (at > now + DAY_MS || now - at > AFFILIATE_COOKIE_DAYS * DAY_MS) return null;
  return { code, at };
}

/**
 * Where `/go/<code>?to=` may send a visitor: a path on our own site, never
 * another host (`//evil`, `/\evil`), the API or another `/go/` link. Else `/`.
 */
export function safeAffiliateRedirect(to: string | null | undefined): string {
  if (typeof to !== "string" || to === "" || to.length > 200) return "/";
  if (!to.startsWith("/") || to.startsWith("//") || to.includes("\\")) return "/";
  if (/[\u0000-\u001f\u007f]/.test(to)) return "/";
  if (to === "/go" || to.startsWith("/go/") || to === "/api" || to.startsWith("/api/")) return "/";
  return to;
}

// ─── Sign-up ───────────────────────────────────────────────────────────

/**
 * Rule 3: a valid store referral and a valid partner link both present → the one
 * opened last. A store referral with no open time counts as older. Ties go to the
 * store referral (no cash owed).
 */
export function pickSignUpSource(input: {
  hasReferrer: boolean;
  referrerOpenedAt: number | null | undefined;
  hasPartner: boolean;
  partnerOpenedAt: number;
}): "referrer" | "partner" | null {
  if (input.hasReferrer && input.hasPartner) {
    return input.partnerOpenedAt > (input.referrerOpenedAt ?? 0) ? "partner" : "referrer";
  }
  if (input.hasPartner) return "partner";
  if (input.hasReferrer) return "referrer";
  return null;
}

// ─── Terms ─────────────────────────────────────────────────────────────

export type AffiliateTerms = { shareBps: number; shareMonths: number | null };

/**
 * A percentage as typed ("20", "12.5", "7.25") → basis points, or null when it
 * isn't 0.01 to AFFILIATE_MAX_SHARE_BPS / 100 with at most two decimals. String
 * work only, no floats.
 */
export function parsePercentToBps(raw: string): number | null {
  const s = raw.trim().replace(/%$/, "").trim();
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  if (bps < 1 || bps > AFFILIATE_MAX_SHARE_BPS) return null;
  return bps;
}

/** 2000 → "20", 1250 → "12.5", 725 → "7.25". */
export function bpsToPercentText(bps: number): string {
  const whole = Math.floor(bps / 100);
  const frac = bps % 100;
  if (frac === 0) return String(whole);
  return `${whole}.${String(frac).padStart(2, "0").replace(/0$/, "")}`;
}

/** "20% for 12 months" / "20% for as long as the store pays". */
export function affiliateTermsText(terms: AffiliateTerms): string {
  const share = `${bpsToPercentText(terms.shareBps)}%`;
  if (terms.shareMonths === null) return `${share} for as long as the store pays`;
  return `${share} for ${terms.shareMonths} ${terms.shareMonths === 1 ? "month" : "months"}`;
}

// ─── Balance ───────────────────────────────────────────────────────────

export type AffiliateBalance = {
  /** Share of every charge inside the stores' windows. */
  earnedPaise: number;
  /** Of that, on charges younger than the hold. */
  heldPaise: number;
  paidPaise: number;
  /** Earned past the hold − paid. Can be negative. */
  payablePaise: number;
};

/** Rule 6. `lines` are the partner's share lines across all their stores. */
export function affiliateBalance(
  lines: readonly { at: Date; sharePaise: number }[],
  payouts: readonly { grossPaise: number }[],
  now: Date,
): AffiliateBalance {
  const cutoff = now.getTime() - AFFILIATE_HOLD_DAYS * DAY_MS;
  let earnedPaise = 0;
  let heldPaise = 0;
  for (const line of lines) {
    earnedPaise += line.sharePaise;
    if (line.at.getTime() > cutoff) heldPaise += line.sharePaise;
  }
  const paidPaise = payouts.reduce((sum, p) => sum + p.grossPaise, 0);
  return { earnedPaise, heldPaise, paidPaise, payablePaise: earnedPaise - heldPaise - paidPaise };
}

// ─── Admin input ───────────────────────────────────────────────────────

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : null));

const codeField = z
  .string()
  .transform((v, ctx) => {
    const code = parseAffiliateCode(v);
    if (!code) {
      ctx.addIssue({
        code: "custom",
        message: `Code: ${AFFILIATE_CODE_MIN}–${AFFILIATE_CODE_MAX} lowercase letters, digits and single hyphens.`,
      });
      return z.NEVER;
    }
    return code;
  });

const percentField = z.string().transform((v, ctx) => {
  const bps = parsePercentToBps(v);
  if (bps === null) {
    ctx.addIssue({
      code: "custom",
      message: `Share: a percentage from 0.01 to ${AFFILIATE_MAX_SHARE_BPS / 100}, at most two decimals.`,
    });
    return z.NEVER;
  }
  return bps;
});

const monthsField = z
  .number()
  .int()
  .min(1, "Months: at least 1.")
  .max(AFFILIATE_MAX_MONTHS, `Months: at most ${AFFILIATE_MAX_MONTHS}.`)
  .nullable();

const emailField = z
  .string()
  .trim()
  .max(254)
  .optional()
  .transform((v) => (v ? v.toLowerCase() : null))
  .refine((v) => v === null || z.email().safeParse(v).success, "Enter a valid email.");

const phoneField = z
  .string()
  .trim()
  .max(20)
  .optional()
  .transform((v) => (v ? v.replace(/[\s-]/g, "") : null))
  .refine((v) => v === null || /^\+91[6-9]\d{9}$/.test(v), "Phone: +91 and a 10-digit mobile number.");

/** POST /api/admin/affiliates. `sharePercent` is text ("20"); `shareMonths` null = no end. */
export const affiliateCreateSchema = z.object({
  code: codeField,
  name: z.string().trim().min(1, "Enter the partner's name.").max(AFFILIATE_NAME_MAX),
  email: emailField,
  phone: phoneField,
  sharePercent: percentField,
  shareMonths: monthsField,
  note: optionalText(AFFILIATE_NOTE_MAX),
});
export type AffiliateCreateInput = z.output<typeof affiliateCreateSchema>;

/** PATCH /api/admin/affiliates/[id]: any field; `stopped` stops or resumes new sign-ups. The code never changes. */
export const affiliateUpdateSchema = z
  .object({
    name: z.string().trim().min(1, "Enter the partner's name.").max(AFFILIATE_NAME_MAX),
    email: emailField,
    phone: phoneField,
    sharePercent: percentField,
    shareMonths: monthsField,
    note: optionalText(AFFILIATE_NOTE_MAX),
    stopped: z.boolean(),
  })
  .partial();
export type AffiliateUpdateInput = z.output<typeof affiliateUpdateSchema>;

export const PAYOUT_METHODS = ["upi", "imps", "neft"] as const;
export const PAYOUT_METHOD_LABEL: Record<(typeof PAYOUT_METHODS)[number], string> = {
  upi: "UPI",
  imps: "IMPS",
  neft: "NEFT",
};

const rupeesField = (label: string, allowZero: boolean) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      const text = v?.trim() ?? "";
      const paise = parseRupeesInput(text === "" && allowZero ? "0" : text);
      if (paise === null || (!allowZero && paise <= 0)) {
        ctx.addIssue({ code: "custom", message: `${label}: an amount in rupees, at most two decimals.` });
        return z.NEVER;
      }
      return paise;
    });

/** POST /api/admin/affiliates/[id]/payouts. Amounts are rupee text; `paidOn` is an IST date. */
export const affiliatePayoutSchema = z
  .object({
    grossRupees: rupeesField("Amount", false),
    tdsRupees: rupeesField("TDS", true),
    method: z.enum(PAYOUT_METHODS),
    reference: z.string().trim().min(4, "Enter the transfer reference (UTR).").max(64),
    paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the date it was paid."),
    note: optionalText(AFFILIATE_NOTE_MAX),
  })
  .refine((v) => v.tdsRupees < v.grossRupees, { message: "TDS must be less than the amount.", path: ["tdsRupees"] });
export type AffiliatePayoutInput = z.output<typeof affiliatePayoutSchema>;

/** What the admin forms say for each error code a route returns. */
export const AFFILIATE_ERROR_TEXT: Record<string, string> = {
  affiliate_code_taken: "Another partner already has that code.",
  not_found: "That partner or payout no longer exists. Reload the page.",
  bad_paid_on: "Pick a real date, today or earlier.",
};
