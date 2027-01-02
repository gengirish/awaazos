import { z } from "zod";

/**
 * Environment validation.
 *
 * Boot-required vars (DATABASE_URL, AUTH_SECRET, AUTH_URL) MUST be present at
 * import time; missing them throws and prevents the server from starting.
 *
 * Feature-gated vars (Anthropic, Sarvam, Razorpay, Gupshup, Vercel Blob,
 * Redis) are optional at boot and only validated by the specific lib that
 * needs them. This lets the app build and run in environments where a
 * given integration isn't configured yet (e.g. CI, local Phase 1 dev).
 */
const envSchema = z.object({
  // Boot-required
  AUTH_SECRET: z.string().min(1, "AUTH_SECRET is required"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  DIRECT_URL: z.string().optional(),
  AUTH_URL: z.string().url().optional(),
  AUTH_TRUST_HOST: z.string().optional(),

  // Feature-gated (validated lazily by their respective integrations)
  ANTHROPIC_API_KEY: z.string().optional(),
  SARVAM_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().startsWith("sk-").optional(),
  GROQ_API_KEY: z.string().startsWith("gsk_").optional(),
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  // AES-256-GCM key for vendors' own Razorpay credentials (lib/secret-box.ts).
  // Length is validated lazily there, so a bad value can't block boot.
  PAYMENT_KEYS_ENCRYPTION_KEY: z.string().optional(),
  // Partners' UPI ID / account number and PAN (lib/partner-payout-details.ts). Its own key, not the one above.
  PARTNER_DETAILS_ENCRYPTION_KEY: z.string().optional(),
  // Razorpay Technology Partner OAuth app ("Connect Razorpay", lib/razorpay-oauth.ts).
  // Use the app's Development credentials with mode "test", Production with "live".
  RAZORPAY_OAUTH_CLIENT_ID: z.string().optional(),
  RAZORPAY_OAUTH_CLIENT_SECRET: z.string().optional(),
  // "test" | "live", checked lazily in lib/razorpay-oauth.ts so a typo can't block boot.
  RAZORPAY_OAUTH_MODE: z.string().optional(),
  // Secret of the app-level webhook (/api/webhooks/razorpay-partner).
  RAZORPAY_PARTNER_WEBHOOK_SECRET: z.string().optional(),
  // Cashfree partner OAuth ("Connect Cashfree", lib/cashfree-oauth.ts). All optional:
  // the button shows only when the API key and the OAuth client id + secret are set.
  CASHFREE_PARTNER_API_KEY: z.string().optional(),
  CASHFREE_OAUTH_CLIENT_ID: z.string().optional(),
  CASHFREE_OAUTH_CLIENT_SECRET: z.string().optional(),
  // "sandbox" | "production", checked lazily; anything but "production" is sandbox.
  CASHFREE_MODE: z.string().optional(),
  // Key that signs the partner webhook (/api/webhooks/cashfree-partner). Unset = the
  // partner API key, which is what Cashfree's docs say signs partner webhooks.
  CASHFREE_PARTNER_WEBHOOK_SECRET: z.string().optional(),
  // Web Push (lib/push.ts). Generate once: `npx web-push generate-vapid-keys`.
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(), // "mailto:ops@example.com"
  AGENTMAIL_API_KEY: z.string().optional(),
  AGENTMAIL_INBOX_ID: z.string().optional(),
  GUPSHUP_API_KEY: z.string().optional(),
  GUPSHUP_APP_NAME: z.string().optional(),
  GUPSHUP_SOURCE_NUMBER: z.string().optional(),
  BLOB_READ_WRITE_TOKEN: z.string().optional(),
  // AI images (lib/ai-image.ts). Server only. Absent → those routes answer 503.
  FAL_KEY: z.string().optional(),
  // Read-write token of a separate PRIVATE Blob store for buyers' payment
  // screenshots (lib/payment-proof.ts). Absent → the upload field is hidden.
  PAYMENT_PROOF_BLOB_READ_WRITE_TOKEN: z.string().optional(),
  REDIS_URL: z.string().optional(),
  // Bearer secret Vercel Cron sends to /api/cron/* (lib/cron-auth.ts). Absent →
  // every cron call is 401, so the trial reminder emails don't go out.
  CRON_SECRET: z.string().optional(),
  // Internal demo-store API (lib/internal-auth.ts). Absent or < 32 chars →
  // every /api/internal/* call is 401. Server-side only; never NEXT_PUBLIC_.
  INTERNAL_API_KEY: z.string().optional(),
  // Login of the internal account that owns demo stores until handover.
  DEMO_OWNER_EMAIL: z.string().optional(),
  // "true" offers "Sizes or colours" in a goods store's item form (lib/item-variants.ts).
  // Read on each /menu render, so it needs no rebuild. Stores that already have them keep them.
  ITEM_VARIANTS_ENABLED: z.string().optional(),
  // Public folder of the Help page's films (lib/help-videos.ts): <base>/<id>.mp4 and .jpg.
  // Unset → /help shows no video buttons. Read on each /help render, so it needs no rebuild.
  HELP_VIDEO_BASE_URL: z.string().optional(),
  // Public folder of the pain-point Reels (lib/pain-reels.ts): <base>/<id>.mp4 and .jpg.
  // Unset → no "Sound familiar?" row on / and every /v/<id> 404s. Those pages are static,
  // so a change needs a redeploy.
  PAIN_REEL_BASE_URL: z.string().optional(),
  // Partner terms (lib/partner-terms.ts rule 4): "1" = partners can accept them on /partner.
  // Unset = the terms are readable on /partner-terms but can't be accepted (draft under review).
  PARTNER_TERMS_ACCEPTING: z.string().optional(),
  // Store builder (lib/store-builder/, docs/STORE_BUILDER_MCP.md). Private Blob store for
  // uploaded draft images (screenshots hold personal data): never the public store.
  STORE_BUILDER_BLOB_READ_WRITE_TOKEN: z.string().optional(),
  // Vision model for extraction; unset = ANTHROPIC_FALLBACK_MODEL.
  STORE_BUILDER_EXTRACT_MODEL: z.string().optional(),
  // Limits, read at call time (lib/store-builder/constants.ts). Unset = the defaults there.
  STORE_DRAFT_TTL_HOURS: z.string().optional(),
  DEMO_STORE_TTL_DAYS: z.string().optional(),
  STORE_BUILDER_DAILY_DRAFT_CAP: z.string().optional(),
  STORE_BUILDER_DAILY_STORE_CAP: z.string().optional(),
  // Store-builder demo store claim (lib/demo-claim-verify-server.ts). Id of the approved Gupshup
  // WhatsApp template whose one parameter {{1}} is the code; unset = the WhatsApp code is not offered.
  DEMO_CLAIM_OTP_TEMPLATE: z.string().optional(),
  // Our Instagram account that receives claim-code DMs (without @); unset = Instagram claim not offered.
  DEMO_CLAIM_INSTAGRAM_HANDLE: z.string().optional(),
  // Instant demo store (/try, lib/try-store*.ts). "1" turns the public route on; anything else = 404.
  TRY_STORE_ENABLED: z.string().optional(),
  // Cloudflare Turnstile secret for /api/try-store; unset = the route refuses (503). The site key is public.
  TURNSTILE_SECRET_KEY: z.string().optional(),
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: z.string().optional(),
  // Model for /try (unset = ANTHROPIC_PRIMARY_MODEL), stores a day across everyone (default 200),
  // model calls a day across everyone (default 400), days before an unkept store lapses (default 7).
  TRY_STORE_MODEL: z.string().optional(),
  TRY_STORE_DAILY_CAP: z.string().optional(),
  TRY_STORE_DAILY_MODEL_CALLS: z.string().optional(),
  TRY_STORE_TTL_DAYS: z.string().optional(),
  // Store-builder MCP route (app/api/mcp): exact browser origins allowed, comma-separated.
  // Unset = any request carrying an Origin header is refused (MCP clients send none).
  MCP_ALLOWED_ORIGINS: z.string().optional(),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const msg = parsed.error.flatten().fieldErrors;
  throw new Error(`Invalid environment: ${JSON.stringify(msg)}`);
}

export const env = {
  ...parsed.data,
  DIRECT_URL: parsed.data.DIRECT_URL ?? parsed.data.DATABASE_URL,
};

/**
 * Helper for feature integrations: assert that a feature-gated env var is
 * present at the time the integration is actually invoked. Throws a clear
 * error rather than silently sending undefined to a third-party SDK.
 */
export function requireEnv<K extends keyof typeof env>(key: K): NonNullable<(typeof env)[K]> {
  const value = env[key];
  if (value === undefined || value === null || value === "") {
    throw new Error(`Required environment variable ${String(key)} is not configured`);
  }
  return value as NonNullable<(typeof env)[K]>;
}
