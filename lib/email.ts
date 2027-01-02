/**
 * Transactional email: password-reset links, buyer sign-in links, billing
 * notices to sellers and demo store claim links.
 *
 * Sends through AgentMail's REST API over plain `fetch`, so this module adds
 * no dependency. Swapping provider (Resend, SES, Postmark) means rewriting
 * `deliver()` and nothing else.
 *
 * Two invariants this file must never break, both load-bearing for the
 * security of the reset flow in app/api/auth/forgot-password/route.ts:
 *
 *   1. It never throws. The caller returns an identical `{ ok: true }` whether
 *      or not the account exists, so an exception here would leak account
 *      existence through the error path.
 *   2. It never logs the reset URL or token. An operator recovering a vendor
 *      out-of-band must mint a fresh token, not read one out of logs.
 */

import { TRIAL_DAYS } from "@/lib/constants";
import { storeBasePaise } from "@/lib/subscription";
import { formatINR } from "@/lib/currency";
import { formatIstDate } from "@/lib/datetime";
import { logger } from "@/lib/logger";
import { trialEndsPhrase } from "@/lib/trial-alerts";
import { BRAND_NAME, BRAND_SIGNOFF } from "@/lib/brand";
import { SUPPORT_EMAIL, SUPPORT_PHONE_DISPLAY } from "@/lib/business-contact";
import { supportWhatsappUrl } from "@/lib/support-contact";
import type { ContactMessage } from "@/lib/contact-message";

export type SendPasswordResetEmailInput = {
  to: string;
  name: string | null;
  url: string;
  expiresAt: Date;
};

const AGENTMAIL_API_BASE = process.env.AGENTMAIL_API_BASE ?? "https://api.agentmail.to/v0";
const SEND_TIMEOUT_MS = 10_000;

/**
 * Seller emails (reset, billing notices, claim links) say how to reach us, and
 * set Reply-To to SUPPORT_EMAIL so a reply lands with the team, not in the
 * sending inbox. Buyer sign-in emails don't: a buyer's contact is the store.
 */
const SELLER_REPLY_TO = [SUPPORT_EMAIL];
const SUPPORT_LINE_TEXT = `Questions? Reply to this email, or WhatsApp us on ${SUPPORT_PHONE_DISPLAY}.`;
const SUPPORT_LINE_HTML = `<p style="color:#64748b;font-size:12px;line-height:1.5;">Questions? Reply to this email, or <a href="${supportWhatsappUrl("store").replace(/&/g, "&amp;")}" style="color:#FF6B00;">WhatsApp us on ${SUPPORT_PHONE_DISPLAY}</a>.</p>`;

type MailConfig = { apiKey: string; inboxId: string };

function getConfig(): MailConfig | null {
  const apiKey = process.env.AGENTMAIL_API_KEY;
  const inboxId = process.env.AGENTMAIL_INBOX_ID;
  if (!apiKey || !inboxId) return null;
  return { apiKey, inboxId };
}

/** Privacy-safe shape for logs: first initial plus full domain. */
function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return "[redacted]";
  return `${local.slice(0, 1)}***@${domain}`;
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildText(greetingName: string, url: string): string {
  return [
    `Namaste ${greetingName},`,
    "",
    `We received a request to reset your ${BRAND_NAME} password.`,
    "This link works once and expires in 30 minutes:",
    "",
    url,
    "",
    "If you didn't ask for this, you can ignore this email — your password will not change.",
    "",
    SUPPORT_LINE_TEXT,
    "",
    BRAND_SIGNOFF,
  ].join("\n");
}

function buildHtml(greetingName: string, url: string): string {
  // Inline attribute styling only — no <style> block, since many inboxes
  // strip them.
  return `<!doctype html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f8fafc;margin:0;padding:32px;">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px;border:1px solid #e2e8f0;">
    <div style="font-weight:700;font-size:18px;color:#FF6B00;">${BRAND_NAME}</div>
    <h1 style="font-size:22px;margin:24px 0 8px 0;color:#1a1a1a;">Reset your password</h1>
    <p style="color:#334155;line-height:1.5;">
      Namaste ${escapeHtml(greetingName)},<br><br>
      We received a request to reset your ${BRAND_NAME} password.
      This link works once and expires in 30 minutes.
    </p>
    <p style="margin:28px 0;">
      <a href="${url}" style="background:#FF6B00;color:#ffffff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block;">
        Reset password
      </a>
    </p>
    <p style="color:#64748b;font-size:12px;line-height:1.5;">
      If the button doesn't work, paste this into your browser:<br>
      <span style="word-break:break-all;">${url}</span>
    </p>
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0;">
    <p style="color:#94a3b8;font-size:11px;line-height:1.5;">
      Someone — possibly you — asked to reset the password for this ${BRAND_NAME}
      account. If it wasn't you, ignore this email; your password will not change.
    </p>
    ${SUPPORT_LINE_HTML}
  </div>
</body>
</html>`;
}

/**
 * Post the message. Returns the provider message id, or null on any failure —
 * failures are logged, never thrown, so the caller's timing stays uniform.
 */
async function deliver(
  config: MailConfig,
  body: { to: string[]; subject: string; text: string; html: string; labels?: string[]; reply_to?: string[] },
  event = "email.password_reset",
): Promise<string | null> {
  const endpoint = `${AGENTMAIL_API_BASE}/inboxes/${encodeURIComponent(config.inboxId)}/messages/send`;
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      logger.error(
        { status: res.status, detail: detail.slice(0, 300) },
        `${event}.rejected`,
      );
      return null;
    }

    const json = (await res.json().catch(() => ({}))) as { message_id?: string };
    return json.message_id ?? null;
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : "unknown" },
      `${event}.request_failed`,
    );
    return null;
  }
}

/**
 * Best-effort send. Always resolves `{ ok: true }` — "delivered", "provider
 * rejected it" and "no provider configured" must be indistinguishable to the
 * caller.
 */
export async function sendPasswordResetEmail(
  input: SendPasswordResetEmailInput,
): Promise<{ ok: true }> {
  const { to, name, url, expiresAt } = input;
  const config = getConfig();
  const greetingName = name?.trim() || "there";

  if (!config) {
    logger.warn(
      {
        toMasked: maskEmail(to),
        expiresAt: expiresAt.toISOString(),
        reason: "AGENTMAIL_API_KEY or AGENTMAIL_INBOX_ID not set",
      },
      "email.password_reset.unconfigured",
    );
    return { ok: true };
  }

  const messageId = await deliver(config, {
    to: [to],
    subject: `Reset your ${BRAND_NAME} password`,
    text: buildText(greetingName, url),
    html: buildHtml(greetingName, url),
    labels: ["password-reset", "transactional"],
    reply_to: SELLER_REPLY_TO,
  });

  logger.info(
    { toMasked: maskEmail(to), messageId, delivered: messageId != null },
    "email.password_reset.sent",
  );

  return { ok: true };
}

// ─── Storefront buyer sign-in (magic link) ──────────────────────────
//
// Same two invariants as the reset flow: never throws (the login route returns
// an identical `{ success: true }` whether or not the email is known), and
// never logs the URL or token.

export type SendCustomerLoginEmailInput = {
  to: string;
  url: string;
  storeName: string;
  expiresAt: Date;
};

function buildCustomerLoginText(storeName: string, url: string): string {
  return [
    "Namaste,",
    "",
    `Here is your sign-in link for ${storeName}.`,
    "It works once and expires in 15 minutes:",
    "",
    url,
    "",
    "If you didn't ask for this, you can ignore this email.",
    "",
    BRAND_SIGNOFF,
  ].join("\n");
}

function buildCustomerLoginHtml(storeName: string, url: string): string {
  const store = escapeHtml(storeName);
  const href = escapeHtml(url);
  return `<!doctype html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f8fafc;margin:0;padding:32px;">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px;border:1px solid #e2e8f0;">
    <div style="font-weight:700;font-size:18px;color:#FF6B00;">${store}</div>
    <h1 style="font-size:22px;margin:24px 0 8px 0;color:#1a1a1a;">Sign in to order</h1>
    <p style="color:#334155;line-height:1.5;">
      Namaste,<br><br>
      Tap the button to sign in at ${store}. This link works once and expires in 15 minutes.
    </p>
    <p style="margin:28px 0;">
      <a href="${href}" style="background:#FF6B00;color:#ffffff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block;">
        Sign in
      </a>
    </p>
    <p style="color:#64748b;font-size:12px;line-height:1.5;">
      If the button doesn't work, paste this into your browser:<br>
      <span style="word-break:break-all;">${href}</span>
    </p>
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0;">
    <p style="color:#94a3b8;font-size:11px;line-height:1.5;">
      Someone — possibly you — asked to sign in with this email on an ${BRAND_NAME}
      storefront. If it wasn't you, ignore this email.
    </p>
  </div>
</body>
</html>`;
}

/**
 * Best-effort send. Always resolves `{ ok: true }`. Store name is
 * vendor-authored, so it is HTML-escaped and stripped of newlines in the subject.
 */
export async function sendCustomerLoginEmail(
  input: SendCustomerLoginEmailInput,
): Promise<{ ok: true }> {
  try {
    const { to, url, expiresAt } = input;
    const storeName = input.storeName.replace(/[\r\n]+/g, " ").trim().slice(0, 80) || `${BRAND_NAME}`;
    const config = getConfig();

    if (!config) {
      logger.warn(
        {
          toMasked: maskEmail(to),
          expiresAt: expiresAt.toISOString(),
          reason: "AGENTMAIL_API_KEY or AGENTMAIL_INBOX_ID not set",
        },
        "email.customer_login.unconfigured",
      );
      return { ok: true };
    }

    const messageId = await deliver(config, {
      to: [to],
      subject: `Your sign-in link for ${storeName}`,
      text: buildCustomerLoginText(storeName, url),
      html: buildCustomerLoginHtml(storeName, url),
      labels: ["customer-login", "transactional"],
    }, "email.customer_login");

    logger.info(
      { toMasked: maskEmail(to), messageId, delivered: messageId != null },
      "email.customer_login.sent",
    );
  } catch {
    // Invariant 1: never throw. No detail logged — it could carry the URL.
    logger.error({}, "email.customer_login.failed");
  }
  return { ok: true };
}

// ─── Billing notices to sellers ─────────────────────────────────────
//
// Same "never throws" rule. These tell the caller whether the provider took the
// message, so a failed send can be retried. Store and owner names are
// vendor-authored: escaped in HTML, stripped of newlines in the subject.

function buildSellerNoticeText(greetingName: string, paragraphs: string[], url: string): string {
  return [
    `Namaste ${greetingName},`,
    "",
    ...paragraphs.flatMap((p) => [p, ""]),
    url,
    "",
    SUPPORT_LINE_TEXT,
    "",
    BRAND_SIGNOFF,
  ].join("\n");
}

function buildSellerNoticeHtml(input: {
  greetingName: string;
  heading: string;
  paragraphs: string[];
  cta: string;
  url: string;
}): string {
  const href = escapeHtml(input.url);
  const body = input.paragraphs
    .map((p) => `<p style="color:#334155;line-height:1.5;">${escapeHtml(p)}</p>`)
    .join("\n    ");
  return `<!doctype html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f8fafc;margin:0;padding:32px;">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px;border:1px solid #e2e8f0;">
    <div style="font-weight:700;font-size:18px;color:#FF6B00;">${BRAND_NAME}</div>
    <h1 style="font-size:22px;margin:24px 0 8px 0;color:#1a1a1a;">${escapeHtml(input.heading)}</h1>
    <p style="color:#334155;line-height:1.5;">Namaste ${escapeHtml(input.greetingName)},</p>
    ${body}
    <p style="margin:28px 0;">
      <a href="${href}" style="background:#FF6B00;color:#ffffff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block;">
        ${escapeHtml(input.cta)}
      </a>
    </p>
    <p style="color:#64748b;font-size:12px;line-height:1.5;">
      If the button doesn't work, paste this into your browser:<br>
      <span style="word-break:break-all;">${href}</span>
    </p>
    ${SUPPORT_LINE_HTML}
  </div>
</body>
</html>`;
}

async function sendSellerNotice(
  input: {
    to: string;
    name: string | null;
    subject: string;
    heading: string;
    paragraphs: string[];
    cta: string;
    url: string;
    labels?: string[];
  },
  event: string,
): Promise<{ delivered: boolean }> {
  try {
    const config = getConfig();
    if (!config) {
      logger.warn({ toMasked: maskEmail(input.to) }, `${event}.unconfigured`);
      return { delivered: false };
    }
    const greetingName = input.name?.trim() || "there";
    const messageId = await deliver(
      config,
      {
        to: [input.to],
        subject: input.subject.replace(/[\r\n]+/g, " ").trim(),
        text: buildSellerNoticeText(greetingName, input.paragraphs, input.url),
        html: buildSellerNoticeHtml({ ...input, greetingName }),
        labels: input.labels ?? ["billing-notice", "transactional"],
        reply_to: SELLER_REPLY_TO,
      },
      event,
    );
    logger.info({ toMasked: maskEmail(input.to), messageId, delivered: messageId != null }, `${event}.sent`);
    return { delivered: messageId != null };
  } catch {
    logger.error({}, `${event}.failed`);
    return { delivered: false };
  }
}

function subscriptionPriceLine(customPricePaise: number | null): string {
  const monthly = formatINR(storeBasePaise("monthly", customPricePaise));
  const yearly = formatINR(storeBasePaise("yearly", customPricePaise));
  return `It costs ${monthly} a month or ${yearly} a year, plus GST.`;
}

export type SendTrialReminderEmailInput = {
  to: string;
  name: string | null;
  storeName: string;
  endsAt: Date;
  /** IST calendar days to `endsAt` (lib/trial-alerts.ts). */
  daysLeft: number;
  billingUrl: string;
  /** This store's own price (lib/subscription.ts). Null = the list price. */
  customPricePaise: number | null;
};

export async function sendTrialReminderEmail(input: SendTrialReminderEmailInput): Promise<{ delivered: boolean }> {
  const when = trialEndsPhrase(input.daysLeft);
  return sendSellerNotice(
    {
      to: input.to,
      name: input.name,
      subject: `Your ${BRAND_NAME} free trial ends ${when}`,
      heading: `Your free trial ends ${when}`,
      paragraphs: [
        `The free trial for ${input.storeName} ends ${when} (${formatIstDate(input.endsAt)}). Subscribe to keep taking orders after that.`,
        subscriptionPriceLine(input.customPricePaise),
        "If you don't subscribe, customers can't place new orders. Your existing orders and records stay available.",
      ],
      cta: "Choose a plan",
      url: input.billingUrl,
    },
    "email.trial_reminder",
  );
}

export type SendStoreLockedEmailInput = {
  to: string;
  name: string | null;
  storeName: string;
  billingUrl: string;
  /** This store's own price (lib/subscription.ts). Null = the list price. */
  customPricePaise: number | null;
};

export type SendOrderCapEmailInput = { to: string; name: string | null; storeName: string; billingUrl: string };

export async function sendOrderCapEmail(input: SendOrderCapEmailInput): Promise<{ delivered: boolean }> {
  return sendSellerNotice(
    {
      to: input.to,
      name: input.name,
      subject: `A customer just tried to order from ${input.storeName}`,
      heading: "A customer just tried to order",
      paragraphs: [
        `A customer just tried to order from ${input.storeName}, but you've reached your plan's order limit for this month, so the order didn't go through.`,
        "Move up to a plan with unlimited orders to keep your store open. The limit also resets at the start of next month.",
      ],
      cta: "See plans",
      url: input.billingUrl,
    },
    "email.order_cap",
  );
}

export async function sendStoreLockedEmail(input: SendStoreLockedEmailInput): Promise<{ delivered: boolean }> {
  return sendSellerNotice(
    {
      to: input.to,
      name: input.name,
      subject: `A customer just tried to order from ${input.storeName}`,
      heading: "A customer just tried to order",
      paragraphs: [
        `A customer just tried to order from ${input.storeName}, but your free trial or plan has ended, so the order didn't go through.`,
        "Subscribe to reopen your store. Your existing orders and records are safe.",
        subscriptionPriceLine(input.customPricePaise),
      ],
      cta: "Reopen my store",
      url: input.billingUrl,
    },
    "email.store_locked",
  );
}

export type SendDemoClaimEmailInput = { to: string; storeName: string; claimUrl: string; expiresAt: Date };

/** The one-time link that makes a demo store the seller's own. Never logs the link. */
export async function sendDemoClaimEmail(input: SendDemoClaimEmailInput): Promise<{ delivered: boolean }> {
  return sendSellerNotice(
    {
      to: input.to,
      name: null,
      subject: `${input.storeName} is ready for you to claim`,
      heading: "Your store is ready",
      paragraphs: [
        `We set up ${input.storeName} on ${BRAND_NAME} for you. Claim it and the store moves to your account, with a ${TRIAL_DAYS}-day free trial.`,
        `You'll choose a password, or sign in if you already use ${BRAND_NAME}. You can hide or delete the sample orders, and you add your own UPI ID before taking real orders.`,
        `The link works once, until ${formatIstDate(input.expiresAt)}.`,
      ],
      cta: "Claim my store",
      url: input.claimUrl,
      labels: ["demo-claim", "transactional"],
    },
    "email.demo_claim",
  );
}

export type SendSupportAccessRequestEmailInput = {
  to: string;
  name: string | null;
  storeName: string;
  /** The store's word for its catalogue, mid-sentence: "menu" / "product list" (`storeVocabulary().catalogue`). */
  catalogue: string;
  /** Settings → Help from support (`/settings/support`) on our own origin. */
  settingsUrl: string;
};

/**
 * Support asking an owner to turn on Help from support (docs/SUPPORT_VIEW_PLAN.md
 * step 3). It asks; it never grants: nothing changes until the owner taps there.
 */
export async function sendSupportAccessRequestEmail(
  input: SendSupportAccessRequestEmailInput,
): Promise<{ delivered: boolean }> {
  return sendSellerNotice(
    {
      to: input.to,
      name: input.name,
      subject: `Can ${BRAND_NAME} support look at ${input.storeName}?`,
      heading: "Can we look at your store?",
      paragraphs: [
        `To help with ${input.storeName}, ${BRAND_NAME} support would like to see your orders, ${input.catalogue} and settings for a while.`,
        "If that's fine, turn on Help from support in Settings. You choose 24 hours or 7 days and can turn it off at any time. Support can look but can't change anything, never sees your buyers' names, phone numbers or addresses, and each visit is listed there for you.",
        "Nothing changes unless you turn it on. If you didn't ask us for help, you can ignore this email.",
      ],
      cta: "Open Help from support",
      url: input.settingsUrl,
      labels: ["support-access-request", "transactional"],
    },
    "email.support_access_request",
  );
}

/**
 * A message from the public contact form (lib/contact-message.ts), to our own
 * inbox. Never logs the sender or the words: the log line says only whether it went.
 */
export async function sendContactMessage(input: ContactMessage): Promise<{ delivered: boolean }> {
  const event = "email.contact_form";
  try {
    const config = getConfig();
    if (!config) {
      logger.warn({}, `${event}.unconfigured`);
      return { delivered: false };
    }
    const name = input.name.replace(/[\r\n]+/g, " ").trim();
    const rows: [string, string][] = [
      ["Name", name],
      ["Email", input.email],
      ["Phone", input.phone || "Not given"],
    ];
    const text = [
      `New message from the ${BRAND_NAME} contact form.`,
      "",
      ...rows.map(([k, v]) => `${k}: ${v}`),
      "",
      input.message,
    ].join("\n");
    const html = `<!doctype html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f8fafc;margin:0;padding:32px;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px;border:1px solid #e2e8f0;">
    <div style="font-weight:700;font-size:18px;color:#FF6B00;">${BRAND_NAME} contact form</div>
    <table style="margin:20px 0;color:#334155;font-size:14px;line-height:1.6;">
      ${rows.map(([k, v]) => `<tr><td style="padding-right:16px;color:#64748b;">${k}</td><td>${escapeHtml(v)}</td></tr>`).join("")}
    </table>
    <p style="color:#1a1a1a;line-height:1.6;white-space:pre-wrap;">${escapeHtml(input.message)}</p>
  </div>
</body>
</html>`;
    const messageId = await deliver(
      config,
      {
        to: [SUPPORT_EMAIL],
        subject: `Contact form: ${name}`.slice(0, 120),
        text,
        html,
        labels: ["contact-form"],
        // Reply answers the visitor; lib/contact-message.ts has checked the address.
        reply_to: [input.email],
      },
      event,
    );
    logger.info({ messageId, delivered: messageId != null }, `${event}.sent`);
    return { delivered: messageId != null };
  } catch {
    logger.error({}, `${event}.failed`);
    return { delivered: false };
  }
}

export type SendPartnerTermsEmailInput = {
  to: string;
  name: string;
  /** "Partner: …", "Terms version: …" lines (partnerConfirmationFacts). */
  facts: string[];
  /** The terms accepted, section by section (PARTNER_TERMS_SECTIONS). */
  sections: readonly { title: string; points: readonly string[] }[];
  version: string;
  statementUrl: string;
  termsUrl: string;
};

/**
 * A partner's copy of the terms they accepted (lib/partner-terms.ts rule 3): the
 * record and the full text, so the proof sits in their own inbox. Plain text and
 * HTML bodies. Never throws; never logs the address in full.
 */
export async function sendPartnerTermsEmail(input: SendPartnerTermsEmailInput): Promise<{ delivered: boolean }> {
  const event = "email.partner_terms";
  try {
    const config = getConfig();
    if (!config) {
      logger.warn({ toMasked: maskEmail(input.to) }, `${event}.unconfigured`);
      return { delivered: false };
    }
    const greetingName = input.name.trim() || "there";
    const intro = `Thank you for accepting the ${BRAND_NAME} partner terms. Keep this email: it is your record of the arrangement and of the exact terms you accepted.`;
    const after = `You can see your stores, earnings and payouts on your partner page at any time, and print or save a statement here: ${input.statementUrl}`;
    const text = [
      `Namaste ${greetingName},`,
      "",
      intro,
      "",
      ...input.facts,
      "",
      after,
      "",
      `The terms you accepted (version ${input.version}, also at ${input.termsUrl}):`,
      "",
      ...input.sections.flatMap((s, i) => [`${i + 1}. ${s.title}`, ...s.points.map((p) => `- ${p}`), ""]),
      SUPPORT_LINE_TEXT,
      "",
      BRAND_SIGNOFF,
    ].join("\n");
    const p = (t: string) => `<p style="color:#334155;line-height:1.5;">${escapeHtml(t)}</p>`;
    const html = `<!doctype html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f8fafc;margin:0;padding:32px;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px;border:1px solid #e2e8f0;">
    <div style="font-weight:700;font-size:18px;color:#FF6B00;">${BRAND_NAME}</div>
    <h1 style="font-size:22px;margin:24px 0 8px 0;color:#1a1a1a;">Your partner terms</h1>
    <p style="color:#334155;line-height:1.5;">Namaste ${escapeHtml(greetingName)},</p>
    ${p(intro)}
    <table role="presentation" style="width:100%;border-collapse:collapse;margin:16px 0;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      ${input.facts.map((f) => `<tr><td style="padding:8px 12px;color:#1a1a1a;font-size:14px;border-bottom:1px solid #e2e8f0;">${escapeHtml(f)}</td></tr>`).join("\n      ")}
    </table>
    <p style="margin:24px 0;">
      <a href="${escapeHtml(input.statementUrl)}" style="background:#BD4F00;color:#ffffff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block;">See my statement</a>
    </p>
    <h2 style="font-size:17px;margin:28px 0 4px 0;color:#1a1a1a;">The terms you accepted (version ${escapeHtml(input.version)})</h2>
    <p style="color:#64748b;font-size:12px;line-height:1.5;">Also published at <a href="${escapeHtml(input.termsUrl)}" style="color:#BD4F00;">${escapeHtml(input.termsUrl)}</a></p>
    ${input.sections
      .map(
        (s, i) =>
          `<h3 style="font-size:15px;margin:20px 0 4px 0;color:#1a1a1a;">${i + 1}. ${escapeHtml(s.title)}</h3><ul style="color:#334155;line-height:1.5;padding-left:20px;margin:0;">${s.points
            .map((pt) => `<li style="margin:4px 0;">${escapeHtml(pt)}</li>`)
            .join("")}</ul>`,
      )
      .join("\n    ")}
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0;">
    ${SUPPORT_LINE_HTML}
  </div>
</body>
</html>`;
    const messageId = await deliver(
      config,
      {
        to: [input.to],
        subject: `Your ${BRAND_NAME} partner terms (version ${input.version})`,
        text,
        html,
        labels: ["partner-terms", "transactional"],
        reply_to: SELLER_REPLY_TO,
      },
      event,
    );
    logger.info({ toMasked: maskEmail(input.to), messageId, delivered: messageId != null }, `${event}.sent`);
    return { delivered: messageId != null };
  } catch {
    logger.error({}, `${event}.failed`);
    return { delivered: false };
  }
}

export type SendPartnerFinalStatementEmailInput = {
  to: string;
  name: string;
  endedOn: string;
  /** Every line, from finalStatementLines (lib/partner-ending.ts). */
  lines: {
    intro: string;
    facts: string[];
    money: string[];
    afterwards: string[];
    stores: string[];
    payouts: string[];
  };
  statementUrl: string;
  termsUrl: string;
};

/**
 * The final statement when a partner's arrangement ends (lib/partner-ending.ts
 * rule 4): who ended it and when, the money at that moment, the stores and the
 * payouts. Text and HTML bodies. Never throws; never logs the address in full.
 */
export async function sendPartnerFinalStatementEmail(
  input: SendPartnerFinalStatementEmailInput,
): Promise<{ delivered: boolean }> {
  const event = "email.partner_final_statement";
  try {
    const config = getConfig();
    if (!config) {
      logger.warn({ toMasked: maskEmail(input.to) }, `${event}.unconfigured`);
      return { delivered: false };
    }
    const greetingName = input.name.trim() || "there";
    const { lines } = input;
    const storesTitle = `Stores you brought (${lines.stores.length})`;
    const payoutsTitle = `Payouts (${lines.payouts.length})`;
    const text = [
      `Namaste ${greetingName},`,
      "",
      lines.intro,
      "",
      ...lines.facts,
      "",
      ...lines.money,
      "",
      ...lines.afterwards,
      "",
      `${storesTitle}:`,
      ...(lines.stores.length ? lines.stores.map((l) => `- ${l}`) : ["- None"]),
      "",
      `${payoutsTitle}:`,
      ...(lines.payouts.length ? lines.payouts.map((l) => `- ${l}`) : ["- None yet"]),
      "",
      `Your statement to print or save: ${input.statementUrl}`,
      `The partner terms: ${input.termsUrl}`,
      "",
      SUPPORT_LINE_TEXT,
      "",
      BRAND_SIGNOFF,
    ].join("\n");
    const p = (t: string) => `<p style="color:#334155;line-height:1.5;">${escapeHtml(t)}</p>`;
    const rows = (items: string[]) =>
      items
        .map((f) => `<tr><td style="padding:8px 12px;color:#1a1a1a;font-size:14px;border-bottom:1px solid #e2e8f0;">${escapeHtml(f)}</td></tr>`)
        .join("\n      ");
    const table = (items: string[]) =>
      `<table role="presentation" style="width:100%;border-collapse:collapse;margin:16px 0;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      ${rows(items)}
    </table>`;
    const list = (items: string[], empty: string) =>
      `<ul style="color:#334155;line-height:1.5;padding-left:20px;margin:0;">${(items.length ? items : [empty])
        .map((l) => `<li style="margin:4px 0;">${escapeHtml(l)}</li>`)
        .join("")}</ul>`;
    const html = `<!doctype html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f8fafc;margin:0;padding:32px;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px;border:1px solid #e2e8f0;">
    <div style="font-weight:700;font-size:18px;color:#FF6B00;">${BRAND_NAME}</div>
    <h1 style="font-size:22px;margin:24px 0 8px 0;color:#1a1a1a;">Your final partner statement</h1>
    <p style="color:#334155;line-height:1.5;">Namaste ${escapeHtml(greetingName)},</p>
    ${p(lines.intro)}
    ${table(lines.facts)}
    <h2 style="font-size:17px;margin:24px 0 4px 0;color:#1a1a1a;">Where things stood on ${escapeHtml(input.endedOn)}</h2>
    ${table(lines.money)}
    ${lines.afterwards.map(p).join("\n    ")}
    <h2 style="font-size:17px;margin:24px 0 4px 0;color:#1a1a1a;">${escapeHtml(storesTitle)}</h2>
    ${list(lines.stores, "None")}
    <h2 style="font-size:17px;margin:24px 0 4px 0;color:#1a1a1a;">${escapeHtml(payoutsTitle)}</h2>
    ${list(lines.payouts, "None yet")}
    <p style="margin:24px 0;">
      <a href="${escapeHtml(input.statementUrl)}" style="background:#BD4F00;color:#ffffff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block;">See my statement</a>
    </p>
    <p style="color:#64748b;font-size:12px;line-height:1.5;">The partner terms: <a href="${escapeHtml(input.termsUrl)}" style="color:#BD4F00;">${escapeHtml(input.termsUrl)}</a></p>
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0;">
    ${SUPPORT_LINE_HTML}
  </div>
</body>
</html>`;
    const messageId = await deliver(
      config,
      {
        to: [input.to],
        subject: `Your ${BRAND_NAME} partner arrangement has ended: final statement`,
        text,
        html,
        labels: ["partner-final-statement", "transactional"],
        reply_to: SELLER_REPLY_TO,
      },
      event,
    );
    logger.info({ toMasked: maskEmail(input.to), messageId, delivered: messageId != null }, `${event}.sent`);
    return { delivered: messageId != null };
  } catch {
    logger.error({}, `${event}.failed`);
    return { delivered: false };
  }
}

export type SendPartnerWelcomeEmailInput = {
  to: string;
  name: string;
  /** Every line, from partnerWelcomeLines (lib/partner-welcome.ts). */
  lines: {
    subject: string;
    heading: string;
    intro: string;
    facts: string[];
    signIn: string;
    cta: string;
    terms: string;
    notYou: string;
  };
  signInUrl: string;
};

/**
 * A partner's sign-in link with their link and share (lib/partner-welcome.ts),
 * sent only to the address the admin confirmed. Text and HTML bodies. Never
 * throws; never logs the address in full or the link.
 */
export async function sendPartnerWelcomeEmail(input: SendPartnerWelcomeEmailInput): Promise<{ delivered: boolean }> {
  const event = "email.partner_welcome";
  try {
    const config = getConfig();
    if (!config) {
      logger.warn({ toMasked: maskEmail(input.to) }, `${event}.unconfigured`);
      return { delivered: false };
    }
    const greetingName = input.name.trim() || "there";
    const { lines } = input;
    const text = [
      `Namaste ${greetingName},`,
      "",
      lines.intro,
      "",
      ...lines.facts,
      "",
      lines.signIn,
      "",
      `${lines.cta}: ${input.signInUrl}`,
      "",
      lines.terms,
      "",
      lines.notYou,
      "",
      SUPPORT_LINE_TEXT,
      "",
      BRAND_SIGNOFF,
    ].join("\n");
    const p = (t: string) => `<p style="color:#334155;line-height:1.5;">${escapeHtml(t)}</p>`;
    const html = `<!doctype html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f8fafc;margin:0;padding:32px;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px;border:1px solid #e2e8f0;">
    <div style="font-weight:700;font-size:18px;color:#FF6B00;">${BRAND_NAME}</div>
    <h1 style="font-size:22px;margin:24px 0 8px 0;color:#1a1a1a;">${escapeHtml(lines.heading)}</h1>
    <p style="color:#334155;line-height:1.5;">Namaste ${escapeHtml(greetingName)},</p>
    ${p(lines.intro)}
    <table role="presentation" style="width:100%;border-collapse:collapse;margin:16px 0;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      ${lines.facts.map((f) => `<tr><td style="padding:8px 12px;color:#1a1a1a;font-size:14px;border-bottom:1px solid #e2e8f0;word-break:break-all;">${escapeHtml(f)}</td></tr>`).join("\n      ")}
    </table>
    ${p(lines.signIn)}
    <p style="margin:24px 0;">
      <a href="${escapeHtml(input.signInUrl)}" style="background:#BD4F00;color:#ffffff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block;">${escapeHtml(lines.cta)}</a>
    </p>
    ${p(lines.terms)}
    <p style="color:#64748b;font-size:13px;line-height:1.5;">${escapeHtml(lines.notYou)}</p>
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0;">
    ${SUPPORT_LINE_HTML}
  </div>
</body>
</html>`;
    const messageId = await deliver(
      config,
      {
        to: [input.to],
        subject: lines.subject,
        text,
        html,
        labels: ["partner-welcome", "transactional"],
        reply_to: SELLER_REPLY_TO,
      },
      event,
    );
    logger.info({ toMasked: maskEmail(input.to), messageId, delivered: messageId != null }, `${event}.sent`);
    return { delivered: messageId != null };
  } catch {
    logger.error({}, `${event}.failed`);
    return { delivered: false };
  }
}

export type SendPartnerPayoutDetailsEmailInput = {
  to: string;
  name: string;
  /** From payoutDetailsChangedLines (lib/partner-payout-details.ts): masked values only. */
  lines: { subject: string; heading: string; intro: string; facts: string[]; notYou: string };
};

/**
 * "Your payout details changed" (lib/partner-payout-details.ts rule 4), to the
 * partner's own sign-in address after a save. Masked values only: never the full
 * UPI ID, account number or PAN. Never throws; a failed send never undoes the save.
 */
export async function sendPartnerPayoutDetailsEmail(
  input: SendPartnerPayoutDetailsEmailInput,
): Promise<{ delivered: boolean }> {
  const event = "email.partner_payout_details";
  try {
    const config = getConfig();
    if (!config) {
      logger.warn({ toMasked: maskEmail(input.to) }, `${event}.unconfigured`);
      return { delivered: false };
    }
    const greetingName = input.name.trim() || "there";
    const { lines } = input;
    const text = [
      `Namaste ${greetingName},`,
      "",
      lines.intro,
      "",
      ...lines.facts,
      "",
      lines.notYou,
      "",
      SUPPORT_LINE_TEXT,
      "",
      BRAND_SIGNOFF,
    ].join("\n");
    const html = `<!doctype html>
<html>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f8fafc;margin:0;padding:32px;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px;border:1px solid #e2e8f0;">
    <div style="font-weight:700;font-size:18px;color:#FF6B00;">${BRAND_NAME}</div>
    <h1 style="font-size:22px;margin:24px 0 8px 0;color:#1a1a1a;">${escapeHtml(lines.heading)}</h1>
    <p style="color:#334155;line-height:1.5;">Namaste ${escapeHtml(greetingName)},</p>
    <p style="color:#334155;line-height:1.5;">${escapeHtml(lines.intro)}</p>
    <table role="presentation" style="width:100%;border-collapse:collapse;margin:16px 0;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      ${lines.facts.map((f) => `<tr><td style="padding:8px 12px;color:#1a1a1a;font-size:14px;border-bottom:1px solid #e2e8f0;word-break:break-all;">${escapeHtml(f)}</td></tr>`).join("\n      ")}
    </table>
    <p style="color:#334155;line-height:1.5;font-weight:600;">${escapeHtml(lines.notYou)}</p>
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0;">
    ${SUPPORT_LINE_HTML}
  </div>
</body>
</html>`;
    const messageId = await deliver(
      config,
      {
        to: [input.to],
        subject: lines.subject,
        text,
        html,
        labels: ["partner-payout-details", "transactional"],
        reply_to: SELLER_REPLY_TO,
      },
      event,
    );
    logger.info({ toMasked: maskEmail(input.to), messageId, delivered: messageId != null }, `${event}.sent`);
    return { delivered: messageId != null };
  } catch {
    logger.error({}, `${event}.failed`);
    return { delivered: false };
  }
}
