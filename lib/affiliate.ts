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
 *    one `AffiliateReferral` (unique on the store, never changed). The store gets
 *    the usual `TRIAL_DAYS` trial, not the seller referral's longer one
 *    (`REFERRED_TRIAL_DAYS`), decided 2026-12-21. A store claimed from a demo
 *    never passes through sign-up, so it stays its intern's.
 * 3. **One source per store.** When the browser also carries a store's `?ref=`
 *    code, the link opened last wins (`pickSignUpSource`), so a store is either a
 *    store referral (free months) or a partner's (cash), never both.
 * 4. **Configurable terms.** Each partner has a share (`shareBps`, up to
 *    AFFILIATE_MAX_SHARE_BPS) and a duration in months from the store's first
 *    charge (`shareMonths`, 1 to AFFILIATE_MAX_MONTHS, or null for as long as the
 *    store pays). Both are copied onto the `AffiliateReferral` at sign-up: a later
 *    change applies to stores that sign up after it, never to past earnings. A new
 *    partner starts at 10% for as long as the store pays (decided 2026-12-21).
 * 5. **Paid on money in only**, derived on read (`storeEarnings` in
 *    lib/sales-earnings.ts): the share of each `subscription.charged` amount ex-GST
 *    inside the store's window, net of referral free-month refunds.
 * 6. **Payable** = earned on charges at least AFFILIATE_HOLD_DAYS old − Σ payouts
 *    (`affiliateBalance`). It can go negative (a store deleted after a payout);
 *    that carries into the next payout. The hold is a comparison on read: no timer.
 * 7. **Payouts are recorded by hand** (`AffiliatePayout`: gross, TDS, net, our own
 *    transfer reference). Nothing here moves money.
 * 8. **A payout settles only what is payable** (`payoutBlock`): payable now must
 *    be at least AFFILIATE_PAYOUT_MIN_PAISE and the amount no more than it. The
 *    server recomputes the balance under a row lock on the partner, so two
 *    payouts can't both pass. One transfer reference per partner (stored
 *    uppercase, unique index), so a double submit can't record it twice.
 * 9. **Archive, never delete** (`archiveBlock`, `partnerOnMainList`). Archiving
 *    sets `Affiliate.archivedAt`: the partner leaves the main list and their link
 *    attributes no new sign-ups (as if stopped). Stores they brought keep their
 *    terms, and earnings and payouts stay. It is refused while anything is owed
 *    or about to be (payable or held above zero), and an archived partner whose
 *    stores pay again is back on the main list until that is paid out: derived
 *    on read, so money due is never hidden. Restore clears `archivedAt`. The code
 *    stays taken. Rows are never deleted (stores and payouts reference them).
 * 10. **The partner's own page, `/partner`** (lib/partner-login-server.ts). A
 *    partner signs in with an ordinary account linked to their record
 *    (`Affiliate.userId`, one account per partner and one partner per account).
 *    The only way to link one is a single-use sign-in link a SUPER_ADMIN makes on
 *    /admin/affiliates (SHA-256 of the token stored, AFFILIATE_LOGIN_LINK_DAYS;
 *    a new link voids the old one). Redeeming it creates a store-less account or
 *    links the signed-in one, and moves the login off any earlier account. The
 *    admin can remove the login. The page reads only rows of the signed-in
 *    account's partner, so there is no id to forge. It shows their links, their
 *    balance and payouts, and per store only the name, sign-up date, billing
 *    state (`partnerStoreStatus`) and share dates: never the owner's contacts,
 *    orders, plan or what the store paid. A stopped or archived partner still
 *    sees it; only new sign-ups stop. Nothing on it writes except accepting the terms
 *    and asking for a copy (rule 11).
 * 11. **Partner terms and statement** (lib/partner-terms.ts). The terms are one
 *    versioned text, public at /partner-terms. A partner accepts the current version
 *    on /partner (`POST /api/partner/terms`, only while PARTNER_TERMS_ACCEPTING=1):
 *    one `AffiliateTermsAcceptance` per partner and version, with their share at that
 *    moment, never deleted and kept when the login is removed. Each acceptance emails
 *    the partner the record and the full text (`POST /api/partner/terms/email` sends
 *    it again, 3 a day), so their proof is in their own inbox. /partner/statement is
 *    the same reads as /partner, laid out to print or save as PDF.
 * 12. **Ending, final and recorded** (lib/partner-ending.ts). A SUPER_ADMIN records
 *    the end on the card (`POST /api/admin/affiliates/[id]/end`, typing the code):
 *    one `AffiliateEnding` per partner, never cleared, with who ended it, a reason
 *    for a conduct ending, and the balance at that moment. It stops the link for
 *    good (the Stop switch answers 409 `affiliate_ended`; sign-up ignores an ended
 *    partner). Stores already brought keep earning and money due is still paid.
 *    The partner is emailed a final statement (`…/end/email` resends it).
 * 13. **Welcome email** (lib/partner-welcome.ts). "Email a sign-in link" on the card
 *    sends the new link, with the partner's /go link and share, to `Affiliate.email`
 *    only after a confirm that shows the address, and only while that address still
 *    matches (409 `partner_email_changed`). No email saved or an ended partner: refused
 *    before the old link is voided. A failed send keeps the link to copy by hand.
 * 14. **Payout details** (lib/partner-payout-details.ts). The partner enters where we
 *    pay them (UPI ID or bank account) and, optionally, PAN and GSTIN on /partner.
 *    The account and PAN are encrypted with their own key; only masks are plain.
 *    A SUPER_ADMIN sees the full values only through a recorded reveal. A replaced
 *    account emails the partner and warns on the payout form for 7 days. Archiving
 *    deletes the account and keeps the PAN. TDS stays typed by hand until the CA
 *    confirms the rules.
 */
import { z } from "zod";

import { parseRupeesInput } from "@/lib/cash-tender";
import { formatINR } from "@/lib/currency";
import { normaliseIndianMobile } from "@/lib/phone";
import type { BillingAccess } from "@/lib/plan";
import { isSelfReferral } from "@/lib/referral";

export { isSelfReferral };

/** The new-partner form's starting terms: 10% for as long as the store pays. */
export const AFFILIATE_DEFAULT_SHARE_BPS = 1000;
export const AFFILIATE_DEFAULT_NO_END = true;
/** The months box when "For as long as the store pays" is unticked. */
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

/**
 * A partner's link that lands on `to` (a page on our site, such as a Reel's
 * `/v/<id>`) instead of the landing page. A plain path stays readable in the
 * message; anything else is encoded. `/go/` checks it again (safeAffiliateRedirect).
 */
export function affiliateLinkTo(code: string, to: string): string {
  const query = /^\/[a-z0-9/_-]*$/i.test(to) ? to : encodeURIComponent(to);
  return `${affiliateLinkPath(code)}?to=${query}`;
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

export type SharePercentResult =
  | { ok: true; bps: number }
  /** `range`: not a number, negative, 0, or over the cap. `decimals`: in range but more than two decimals. */
  | { ok: false; reason: "empty" | "range" | "decimals" };

/**
 * A percentage as typed ("20", "12.5", "12,5", "7.25%") → basis points, or why
 * not. A single comma with no dot is a decimal comma (shares stop at 50, so it
 * can't be a thousands separator). A value out of range says so before its
 * decimals do ("75.555" → range, "33.333" → decimals). String work only, no
 * floats, nothing rounded.
 */
export function parseSharePercent(raw: string): SharePercentResult {
  let s = raw.trim().replace(/%$/, "").trim();
  if (s === "") return { ok: false, reason: "empty" };
  if (/^[^.,]*,[^.,]*$/.test(s)) s = s.replace(",", ".");
  const m = /^(-)?(\d*)(?:\.(\d+))?$/.exec(s);
  if (!m || (m[2] === "" && m[3] === undefined) || m[1]) return { ok: false, reason: "range" };
  const whole = (m[2] ?? "").replace(/^0+/, "") || "0";
  const frac = m[3] ?? "";
  if (whole.length > 3) return { ok: false, reason: "range" };
  const bps = Number(whole) * 100 + Number(frac.slice(0, 2).padEnd(2, "0"));
  const beyondTwo = /[1-9]/.test(frac.slice(2));
  if (bps === 0 || bps > AFFILIATE_MAX_SHARE_BPS || (bps === AFFILIATE_MAX_SHARE_BPS && beyondTwo)) {
    return { ok: false, reason: "range" };
  }
  if (frac.length > 2) return { ok: false, reason: "decimals" };
  return { ok: true, bps };
}

/** `parseSharePercent` → basis points, or null when it isn't a valid share. */
export function parsePercentToBps(raw: string): number | null {
  const r = parseSharePercent(raw);
  return r.ok ? r.bps : null;
}

export type MonthsResult = { ok: true; months: number } | { ok: false; reason: "empty" | "range" };

/** Months as typed or sent: a whole number from 1 to AFFILIATE_MAX_MONTHS ("12", 12), or why not. */
export function parseShareMonths(raw: string | number): MonthsResult {
  if (typeof raw === "string" && raw.trim() === "") return { ok: false, reason: "empty" };
  const n = typeof raw === "number" ? raw : /^\d{1,3}$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > AFFILIATE_MAX_MONTHS) return { ok: false, reason: "range" };
  return { ok: true, months: n };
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

// ─── The partner's page (rule 10) ──────────────────────────────────────

export const AFFILIATE_LOGIN_LINK_DAYS = 7;

/** Where a store a partner brought stands, as the partner may see it. Never the plan or the price. */
export type PartnerStoreStatus = "trial" | "paying" | "not_paying";

/**
 * `billingAccess` → the partner's view. A grandfathered FREE store (never asked
 * to pay) reads as "not paying", the same as a locked one: neither earns.
 */
export function partnerStoreStatus(access: BillingAccess): PartnerStoreStatus {
  if (access.kind === "paid") return "paying";
  if (access.kind === "trial") return "trial";
  return "not_paying";
}

export const PARTNER_STORE_STATUS_LABEL: Record<PartnerStoreStatus, string> = {
  trial: "On free trial",
  paying: "Paying",
  not_paying: "Not paying",
};

/** Sign-in link tokens from the URL: anything outside this length is not one of ours. */
export function plausiblePartnerLinkToken(token: string): boolean {
  return token.length >= 16 && token.length <= 256 && /^[A-Za-z0-9_-]+$/.test(token);
}

/** What the sign-in link page says for each error code its routes return. */
export const PARTNER_LINK_ERROR_TEXT: Record<string, string> = {
  invalid_or_expired: "This link has already been used or has expired. Ask us for a new one.",
  email_in_use: "An account already uses this email. Sign in with it, then open this link again.",
  account_already_partner: "This account already opens another partner page. Sign in with a different account.",
};

// ─── Admin input ───────────────────────────────────────────────────────

/**
 * What the partner forms say under each field. The schemas below carry these
 * messages, so the client (on blur and submit) and the routes say the same thing.
 */
export const AFFILIATE_FIELD_TEXT = {
  nameEmpty: "Enter the partner's name.",
  nameLong: `Name: at most ${AFFILIATE_NAME_MAX} characters.`,
  codeEmpty: "Enter a link code.",
  code: `Link code: ${AFFILIATE_CODE_MIN}–${AFFILIATE_CODE_MAX} lowercase letters, digits and single hyphens.`,
  email: "Enter a valid email.",
  phone: "Enter a 10-digit Indian mobile number.",
  shareEmpty: "Enter a share.",
  shareRange: `Share must be between 0.01 and ${AFFILIATE_MAX_SHARE_BPS / 100}.`,
  shareDecimals: "Use at most two decimals.",
  months: `Months must be a whole number from 1 to ${AFFILIATE_MAX_MONTHS}.`,
  noteLong: `Note: at most ${AFFILIATE_NOTE_MAX} characters.`,
} as const;

const SHARE_MESSAGE: Record<Extract<SharePercentResult, { ok: false }>["reason"], string> = {
  empty: AFFILIATE_FIELD_TEXT.shareEmpty,
  range: AFFILIATE_FIELD_TEXT.shareRange,
  decimals: AFFILIATE_FIELD_TEXT.shareDecimals,
};

/** The form's message for a share as typed, or null when it is valid. */
export function sharePercentError(raw: string): string | null {
  const r = parseSharePercent(raw);
  return r.ok ? null : SHARE_MESSAGE[r.reason];
}

const optionalText = (max: number, message: string) =>
  z
    .string()
    .trim()
    .max(max, message)
    .optional()
    .transform((v) => (v ? v : null));

const nameField = z
  .string({ error: AFFILIATE_FIELD_TEXT.nameEmpty })
  .trim()
  .min(1, AFFILIATE_FIELD_TEXT.nameEmpty)
  .max(AFFILIATE_NAME_MAX, AFFILIATE_FIELD_TEXT.nameLong);

const codeField = z.string({ error: AFFILIATE_FIELD_TEXT.codeEmpty }).transform((v, ctx) => {
  if (v.trim() === "") {
    ctx.addIssue({ code: "custom", message: AFFILIATE_FIELD_TEXT.codeEmpty });
    return z.NEVER;
  }
  const code = parseAffiliateCode(v);
  if (!code) {
    ctx.addIssue({ code: "custom", message: AFFILIATE_FIELD_TEXT.code });
    return z.NEVER;
  }
  return code;
});

const percentField = z.string({ error: AFFILIATE_FIELD_TEXT.shareEmpty }).transform((v, ctx) => {
  const r = parseSharePercent(v);
  if (!r.ok) {
    ctx.addIssue({ code: "custom", message: SHARE_MESSAGE[r.reason] });
    return z.NEVER;
  }
  return r.bps;
});

/** A number or the text as typed ("12"); null = for as long as the store pays. */
const monthsField = z
  .union([z.number(), z.string(), z.null()], { error: AFFILIATE_FIELD_TEXT.months })
  .transform((v, ctx) => {
    if (v === null) return null;
    const r = parseShareMonths(v);
    if (!r.ok) {
      ctx.addIssue({ code: "custom", message: AFFILIATE_FIELD_TEXT.months });
      return z.NEVER;
    }
    return r.months;
  });

const emailField = z
  .string()
  .trim()
  .max(254, AFFILIATE_FIELD_TEXT.email)
  .optional()
  .transform((v) => (v ? v.toLowerCase() : null))
  .refine((v) => v === null || z.email().safeParse(v).success, AFFILIATE_FIELD_TEXT.email);

/**
 * A partner's phone as typed → E.164: "98765 43210", "+91 98765-43210",
 * "919876543210" (lib/phone.ts) and, here only, "09876543210" with a trunk 0.
 * The shared helper leaves 0 + 10 digits alone because an STD landline
 * ("080 2345 6789") is written the same way and riders / checkout must refuse
 * it. A partner's number is an admin-typed contact, and its E.164 form is the
 * same either way, so the partner form takes it.
 */
export function normalisePartnerPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  return normaliseIndianMobile(digits.length === 11 && digits.startsWith("0") ? digits.slice(1) : raw);
}

/** E.164 Indian mobile (6–9 first) or nothing. */
const phoneField = z
  .string()
  .max(30, AFFILIATE_FIELD_TEXT.phone)
  .optional()
  .transform((v) => {
    const t = v?.trim() ?? "";
    return t ? normalisePartnerPhone(t) : null;
  })
  .refine((v) => v === null || /^\+91[6-9]\d{9}$/.test(v), AFFILIATE_FIELD_TEXT.phone);

/** POST /api/admin/affiliates. `sharePercent` is text ("20"); `shareMonths` a number or text, null = no end. */
export const affiliateCreateSchema = z.object({
  code: codeField,
  name: nameField,
  email: emailField,
  phone: phoneField,
  sharePercent: percentField,
  shareMonths: monthsField,
  note: optionalText(AFFILIATE_NOTE_MAX, AFFILIATE_FIELD_TEXT.noteLong),
});
export type AffiliateCreateInput = z.output<typeof affiliateCreateSchema>;

/** PATCH /api/admin/affiliates/[id]: any field; `stopped` stops or resumes new sign-ups. The code never changes. */
export const affiliateUpdateSchema = z
  .object({
    name: nameField,
    email: emailField,
    phone: phoneField,
    sharePercent: percentField,
    shareMonths: monthsField,
    note: optionalText(AFFILIATE_NOTE_MAX, AFFILIATE_FIELD_TEXT.noteLong),
    stopped: z.boolean(),
  })
  .partial();
export type AffiliateUpdateInput = z.output<typeof affiliateUpdateSchema>;

export const AFFILIATE_FIELDS = ["name", "code", "email", "phone", "sharePercent", "shareMonths", "note"] as const;
export type AffiliateField = (typeof AFFILIATE_FIELDS)[number];
export type AffiliateFieldErrors = Partial<Record<AffiliateField, string>>;

/**
 * Zod issues (from `safeParse` on the client, or a route's 400 `issues`) → the
 * first message for each form field. Issues that name no field are dropped; the
 * caller shows a banner when nothing maps.
 */
export function affiliateFieldErrors(issues: unknown): AffiliateFieldErrors {
  return fieldErrorsFromIssues(issues, AFFILIATE_FIELDS);
}

/** `affiliateFieldErrors` for any form: the first message per field in `fields`. */
export function fieldErrorsFromIssues<F extends string>(issues: unknown, fields: readonly F[]): Partial<Record<F, string>> {
  const out: Partial<Record<F, string>> = {};
  if (!Array.isArray(issues)) return out;
  for (const issue of issues) {
    const path = (issue as { path?: unknown } | null)?.path;
    const key = Array.isArray(path) ? path[0] : undefined;
    const message = (issue as { message?: unknown } | null)?.message;
    if (typeof key !== "string" || typeof message !== "string") continue;
    if ((fields as readonly string[]).includes(key) && !out[key as F]) out[key as F] = message;
  }
  return out;
}

/** Route error codes that belong to one field rather than the whole form. */
export const AFFILIATE_ERROR_FIELD: Partial<Record<string, AffiliateField>> = {
  affiliate_code_taken: "code",
};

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

export const PAYOUT_REFERENCE_MIN = 4;
export const PAYOUT_REFERENCE_MAX = 64;

/** The payout form's messages, carried by the schema below. */
export const PAYOUT_FIELD_TEXT = {
  referenceEmpty: "Enter the transfer reference (UTR).",
  referenceLong: `Transfer reference: at most ${PAYOUT_REFERENCE_MAX} characters.`,
  tdsOverAmount: "TDS must be less than the amount.",
  paidOn: "Pick the date it was paid.",
} as const;

/**
 * POST /api/admin/affiliates/[id]/payouts. Amounts are rupee text (paise out);
 * TDS is 0 or more and less than the amount, so something was sent; the UTR is
 * trimmed and uppercased, so one transfer can't be recorded twice in two cases;
 * `paidOn` is an IST date. Whether the balance allows it is the server's call
 * (`payoutBlock`, recomputed in recordAffiliatePayout).
 */
export const affiliatePayoutSchema = z
  .object({
    grossRupees: rupeesField("Amount", false),
    tdsRupees: rupeesField("TDS", true),
    method: z.enum(PAYOUT_METHODS),
    reference: z
      .string({ error: PAYOUT_FIELD_TEXT.referenceEmpty })
      .trim()
      .min(PAYOUT_REFERENCE_MIN, PAYOUT_FIELD_TEXT.referenceEmpty)
      .max(PAYOUT_REFERENCE_MAX, PAYOUT_FIELD_TEXT.referenceLong)
      .transform((v) => v.toUpperCase()),
    paidOn: z.string({ error: PAYOUT_FIELD_TEXT.paidOn }).regex(/^\d{4}-\d{2}-\d{2}$/, PAYOUT_FIELD_TEXT.paidOn),
    note: optionalText(AFFILIATE_NOTE_MAX, AFFILIATE_FIELD_TEXT.noteLong),
  })
  .refine((v) => v.tdsRupees < v.grossRupees, { message: PAYOUT_FIELD_TEXT.tdsOverAmount, path: ["tdsRupees"] });
export type AffiliatePayoutInput = z.output<typeof affiliatePayoutSchema>;

export type PayoutBlock = "payout_below_minimum" | "payout_over_payable";

/**
 * Rule 8 (D1): a payout settles only what is payable now, and only once that is
 * at least AFFILIATE_PAYOUT_MIN_PAISE. Smaller (or negative) balances carry over.
 * The server runs this on a balance it recomputes under a row lock; the page
 * runs the minimum half to disable the form.
 */
export function payoutBlock(grossPaise: number, payablePaise: number): PayoutBlock | null {
  if (payablePaise < AFFILIATE_PAYOUT_MIN_PAISE) return "payout_below_minimum";
  if (grossPaise > payablePaise) return "payout_over_payable";
  return null;
}

/** "Payable balance ₹120.00 is below the ₹500.00 payout minimum." */
export function payoutBelowMinimumText(payablePaise: number): string {
  return `Payable balance ${formatINR(payablePaise)} is below the ${formatINR(AFFILIATE_PAYOUT_MIN_PAISE)} payout minimum.`;
}

/** "Amount is more than the payable balance, ₹1,000.00." */
export function payoutOverPayableText(payablePaise: number): string {
  return `Amount is more than the payable balance, ${formatINR(payablePaise)}.`;
}

// ─── Archive (rule 9, D6) ──────────────────────────────────────────────

/** Anything owed now or once the hold ends. A negative payable (we overpaid) is not owed. */
export function partnerHasMoneyDue(balance: Pick<AffiliateBalance, "payablePaise" | "heldPaise">): boolean {
  return balance.payablePaise > 0 || balance.heldPaise > 0;
}

/** Null when the partner can be archived. */
export function archiveBlock(balance: Pick<AffiliateBalance, "payablePaise" | "heldPaise">): "affiliate_has_balance" | null {
  return partnerHasMoneyDue(balance) ? "affiliate_has_balance" : null;
}

/** Not archived, or archived but owed money again: either way it belongs on the main list. */
export function partnerOnMainList(p: {
  archivedAt: Date | null;
  balance: Pick<AffiliateBalance, "payablePaise" | "heldPaise">;
}): boolean {
  return p.archivedAt === null || partnerHasMoneyDue(p.balance);
}

export const ARCHIVE_BLOCKED_TEXT = "Can't archive while money is due (payable or in the hold). Pay it out first.";

export const PAYOUT_FIELDS = ["grossRupees", "tdsRupees", "method", "reference", "paidOn", "note"] as const;
export type PayoutField = (typeof PAYOUT_FIELDS)[number];

/** Route error codes that belong to one payout field rather than the whole form. */
export const PAYOUT_ERROR_FIELD: Partial<Record<string, PayoutField>> = {
  payout_over_payable: "grossRupees",
  payout_reference_taken: "reference",
  bad_paid_on: "paidOn",
};

/** What the admin forms say for each error code a route returns. */
export const AFFILIATE_ERROR_TEXT: Record<string, string> = {
  affiliate_code_taken: "Another partner already has that code.",
  not_found: "That partner or payout no longer exists. Reload the page.",
  bad_paid_on: "Pick a real date, today or earlier.",
  payout_below_minimum: `The payable balance is below the ${formatINR(AFFILIATE_PAYOUT_MIN_PAISE)} payout minimum. Reload the page.`,
  payout_over_payable: "Amount is more than the payable balance. Reload the page to see it.",
  payout_reference_taken: "This partner already has a payout with that transfer reference.",
  affiliate_has_balance: `${ARCHIVE_BLOCKED_TEXT} Reload the page to see the balance.`,
  no_login: "This partner has no login or sign-in link to remove. Reload the page.",
};
