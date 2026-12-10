/**
 * Merchant-verified claim of a store-builder demo store: the pure rules.
 * Server side: lib/demo-claim-verify-server.ts. Sender: lib/demo-claim-sender.ts.
 *
 * A store-builder demo store (`isDemo` and `demoExpiresAt` set) lapses unless the
 * real merchant claims it. A signed-in account alone is not enough: the claimant
 * proves they run the business by one of two methods first.
 *
 * - `whatsapp_otp`: a 6-digit code sent to the store's saved WhatsApp number.
 *   10 minutes, 5 tries, single use.
 * - `instagram_code`: the claimant DMs a code ("AWZ-7K3QXP") from the store's
 *   Instagram account to ours; a platform ADMIN who received it confirms it.
 *   48 hours. We never read Instagram ourselves.
 *
 * Codes are stored only as a keyed hash (server file). No node imports here, so
 * client components can read the constants and wording.
 */

export const CLAIM_METHODS = ["whatsapp_otp", "instagram_code"] as const;
export type ClaimMethod = (typeof CLAIM_METHODS)[number];

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export const OTP_TTL_MS = 10 * MINUTE_MS;
export const INSTAGRAM_CODE_TTL_MS = 48 * HOUR_MS;
/** Wrong codes (OTP) or wrong admin entries (Instagram) before a verification locks. */
export const MAX_CODE_ATTEMPTS = 5;
/** After verification, the claimant has this long to finish the claim. */
export const VERIFIED_CLAIM_WINDOW_MS = 72 * HOUR_MS;
/** Codes started for one store in an hour (any claimant): stops spamming the merchant's WhatsApp. */
export const STARTS_PER_STORE_PER_HOUR = 5;
/** Codes one account may start in a day, across stores. */
export const STARTS_PER_CLAIMANT_PER_DAY = 10;

export const OTP_LENGTH = 6;
export const INSTAGRAM_CODE_PREFIX = "AWZ-";
/** No 0/O, 1/I/L: the merchant types it into an Instagram DM by hand. */
export const INSTAGRAM_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const INSTAGRAM_CODE_BODY_LENGTH = 6;

export function isClaimMethod(v: unknown): v is ClaimMethod {
  return typeof v === "string" && (CLAIM_METHODS as readonly string[]).includes(v);
}

export function ttlFor(method: ClaimMethod): number {
  return method === "whatsapp_otp" ? OTP_TTL_MS : INSTAGRAM_CODE_TTL_MS;
}

/** Uniform random index below `n` from a CSPRNG (rejection sampling, no modulo bias). */
function randomIndex(n: number, random: (buf: Uint32Array) => Uint32Array): number {
  const limit = Math.floor(0x1_0000_0000 / n) * n;
  const buf = new Uint32Array(1);
  for (;;) {
    random(buf);
    const x = buf[0]!;
    if (x < limit) return x % n;
  }
}

const cryptoRandom = (buf: Uint32Array) => globalThis.crypto.getRandomValues(buf);

/** "042917": six digits, leading zeros kept. */
export function generateOtp(random: (buf: Uint32Array) => Uint32Array = cryptoRandom): string {
  let out = "";
  for (let i = 0; i < OTP_LENGTH; i++) out += String(randomIndex(10, random));
  return out;
}

/** "AWZ-7K3QXP". */
export function generateInstagramCode(random: (buf: Uint32Array) => Uint32Array = cryptoRandom): string {
  let body = "";
  for (let i = 0; i < INSTAGRAM_CODE_BODY_LENGTH; i++) {
    body += INSTAGRAM_CODE_ALPHABET[randomIndex(INSTAGRAM_CODE_ALPHABET.length, random)];
  }
  return `${INSTAGRAM_CODE_PREFIX}${body}`;
}

/** What the person typed → the six digits, or null. Spaces and dashes are ignored. */
export function normaliseOtp(raw: string): string | null {
  const digits = raw.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
}

/**
 * What the admin pasted from the DM → "AWZ-XXXXXX", or null. Case, spaces and a
 * missing or space-separated prefix are forgiven; letters outside the alphabet are not.
 */
export function normaliseInstagramCode(raw: string): string | null {
  const s = raw.toUpperCase().replace(/[\s-]/g, "");
  const body = s.startsWith("AWZ") ? s.slice(3) : s;
  if (body.length !== INSTAGRAM_CODE_BODY_LENGTH) return null;
  for (const ch of body) if (!INSTAGRAM_CODE_ALPHABET.includes(ch)) return null;
  return `${INSTAGRAM_CODE_PREFIX}${body}`;
}

export type VerificationRow = {
  attempts: number;
  expiresAt: Date;
  verifiedAt: Date | null;
  usedAt: Date | null;
};

export type VerificationState = "pending" | "verified" | "used" | "expired" | "locked";

/**
 * Where a verification stands, derived on every read (no timers). A verified one
 * stays usable for VERIFIED_CLAIM_WINDOW_MS after verification, whatever its code's
 * own expiry.
 */
export function verificationState(v: VerificationRow, now: Date = new Date()): VerificationState {
  if (v.usedAt) return "used";
  if (v.verifiedAt) {
    return v.verifiedAt.getTime() + VERIFIED_CLAIM_WINDOW_MS > now.getTime() ? "verified" : "expired";
  }
  if (v.attempts >= MAX_CODE_ATTEMPTS) return "locked";
  if (v.expiresAt.getTime() <= now.getTime()) return "expired";
  return "pending";
}

export function attemptsLeft(v: Pick<VerificationRow, "attempts">): number {
  return Math.max(0, MAX_CODE_ATTEMPTS - v.attempts);
}

/** "•••• 3210": what the claimant sees of the number the code went to. Never more than the last 4. */
export function maskedWhatsapp(last4: string | null | undefined): string {
  const digits = (last4 ?? "").replace(/\D/g, "").slice(-4);
  return digits.length === 4 ? `•••• ${digits}` : "the store’s WhatsApp number";
}

/** A WhatsApp number we can send a code to: an Indian mobile in E.164. */
export function isSendableWhatsapp(e164: string | null | undefined): boolean {
  return typeof e164 === "string" && /^\+91[6-9]\d{9}$/.test(e164);
}

export type MethodAvailability = {
  method: ClaimMethod;
  available: boolean;
  /** Why not, in words for the claimant; null when available. */
  reason: string | null;
};

/**
 * Which methods a store offers. WhatsApp needs a saved Indian mobile and a
 * configured sender (Gupshup + an approved template); Instagram needs the store's
 * handle and our receiving account.
 */
export function methodAvailability(
  store: { whatsappNumber: string | null; instagramHandle: string | null },
  config: { otpSenderAvailable: boolean; ourInstagramHandle: string | null },
): MethodAvailability[] {
  const wa: MethodAvailability = !isSendableWhatsapp(store.whatsappNumber)
    ? { method: "whatsapp_otp", available: false, reason: "This store has no WhatsApp number saved." }
    : !config.otpSenderAvailable
      ? { method: "whatsapp_otp", available: false, reason: "WhatsApp codes aren’t switched on yet." }
      : { method: "whatsapp_otp", available: true, reason: null };
  const ig: MethodAvailability = !store.instagramHandle?.trim()
    ? { method: "instagram_code", available: false, reason: "This store has no Instagram account saved." }
    : !config.ourInstagramHandle?.trim()
      ? { method: "instagram_code", available: false, reason: "Instagram checks aren’t switched on yet." }
      : { method: "instagram_code", available: true, reason: null };
  return [wa, ig];
}

/**
 * A store this flow may hand over: a live store-builder demo store. Outreach demo
 * stores (`demoExpiresAt` null) keep their email claim link; a lapsed one is gone.
 */
export function isClaimableStoreBuilderDemo(
  v: { isDemo: boolean; isActive: boolean; demoExpiresAt: Date | null },
  now: Date = new Date(),
): boolean {
  return v.isDemo && v.isActive && v.demoExpiresAt != null && v.demoExpiresAt.getTime() > now.getTime();
}

/** "@handle" for display; the stored handle is bare and lower-case. */
export function atHandle(handle: string | null | undefined): string {
  const h = (handle ?? "").trim().replace(/^@+/, "");
  return h ? `@${h}` : "";
}
