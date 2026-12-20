/**
 * "Connect Cashfree": the seller links the Cashfree account she already has to
 * our Cashfree partner app, and we get an access token for HER account. Money
 * settles into her own Cashfree balance. This is OAuth access to her account,
 * never Cashfree's sub-merchant onboarding ("Create Merchant") or split
 * settlement, which would put the platform in the flow of funds.
 *
 * Server-only. Plan and doc notes: docs/CASHFREE_CONNECT_PLAN.md. Endpoints (partner
 * API, headers `x-partner-apikey` + `oauth-client-id`):
 *   auth link  POST {partners}/oauth/auth_link   → { auth_link } (valid 1 h)
 *   token      POST {partners}/oauth/token       (authorization_code | refresh_token)
 *   revoke     POST {partners}/oauth/{merchant_id}/revoke
 *   status     GET  {partners}/merchants/{merchant_id}
 * Access tokens last 24 h, refresh tokens 90 days, and refresh tokens ROTATE:
 * issuing a new one kills the old one at once (see refreshVendorCashfreeTokens'
 * lock in lib/storefront-cashfree.ts).
 *
 * Never log tokens, the API key, the client secret, the auth code or the state.
 */

import crypto from "node:crypto";

import { requireEnv } from "@/lib/env";
import { withTimeout } from "@/lib/with-timeout";

const TIMEOUT_MS = 8_000;
const STATE_TTL_MS = 10 * 60 * 1000;
/** Refresh tokens live 90 days; treat them as dead a day early. */
const REFRESH_TOKEN_LIFETIME_MS = 89 * 24 * 60 * 60 * 1000;

/** The signed vendor + nonce, in an httpOnly cookie scoped to the callback. */
export const CASHFREE_STATE_COOKIE = "awz_cf_oauth";
export const CASHFREE_STATE_MAX_AGE_S = STATE_TTL_MS / 1000;

export type CashfreeMode = "sandbox" | "production";

export type CashfreeConfig = {
  apiKey: string;
  clientId: string;
  clientSecret: string;
  mode: CashfreeMode;
};

/** Null when the partner app isn't set up on this deploy (Connect Cashfree stays hidden). */
export function cashfreeConfig(): CashfreeConfig | null {
  const apiKey = process.env.CASHFREE_PARTNER_API_KEY?.trim();
  const clientId = process.env.CASHFREE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = process.env.CASHFREE_OAUTH_CLIENT_SECRET?.trim();
  if (!apiKey || !clientId || !clientSecret) return null;
  // Anything but an explicit "production" is sandbox: a typo must not take real money.
  const mode: CashfreeMode = process.env.CASHFREE_MODE?.trim().toLowerCase() === "production" ? "production" : "sandbox";
  return { apiKey, clientId, clientSecret, mode };
}

export function isCashfreeConfigured(): boolean {
  return cashfreeConfig() !== null;
}

export function partnersBase(mode: CashfreeMode): string {
  return mode === "production" ? "https://api.cashfree.com/partners" : "https://api-sandbox.cashfree.com/partners";
}

export function pgBase(mode: CashfreeMode): string {
  return mode === "production" ? "https://api.cashfree.com/pg" : "https://sandbox.cashfree.com/pg";
}

/** Where Cashfree sends the seller back. Must be the redirect URL set on the partner app. */
export function cashfreeRedirectUri(baseUrl: string): string {
  return `${baseUrl}/api/vendor/payments/cashfree/callback`;
}

// ─── State (CSRF) ───────────────────────────────────────────────────

type StatePayload = { v: string; n: string; e: number };

function stateKey(): string {
  return `cashfree-oauth-state:${requireEnv("AUTH_SECRET")}`;
}

function sign(data: string): string {
  return crypto.createHmac("sha256", stateKey()).update(data, "utf8").digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

/**
 * Cashfree caps `state` at 64 characters, so unlike Connect Razorpay the state is
 * only a random nonce (32 chars). The vendor id and expiry ride in the cookie,
 * signed, beside the same nonce: the flow can only finish in this browser, for
 * the vendor that started it, within 10 minutes.
 */
export function createCashfreeState(vendorId: string, now: Date = new Date()): { state: string; cookie: string } {
  const nonce = crypto.randomBytes(24).toString("base64url");
  const payload: StatePayload = { v: vendorId, n: nonce, e: now.getTime() + STATE_TTL_MS };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return { state: nonce, cookie: `${body}.${sign(body)}` };
}

/** The vendor id the flow was started for, or null if forged, expired or not this browser's. */
export function readCashfreeState(
  state: string | null | undefined,
  cookie: string | null | undefined,
  now: Date = new Date(),
): string | null {
  if (!state || !cookie || state.length > 64 || cookie.length > 1024) return null;
  const dot = cookie.indexOf(".");
  if (dot <= 0) return null;
  const body = cookie.slice(0, dot);
  if (!safeEqual(cookie.slice(dot + 1), sign(body))) return null;
  let payload: Partial<StatePayload>;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Partial<StatePayload>;
  } catch {
    return null;
  }
  if (typeof payload.v !== "string" || typeof payload.n !== "string" || typeof payload.e !== "number") return null;
  if (payload.e < now.getTime()) return null;
  if (!safeEqual(payload.n, state)) return null;
  return payload.v;
}

// ─── Partner API ────────────────────────────────────────────────────

export class CashfreeOauthError extends Error {
  constructor(
    public readonly status: number,
    public readonly op: string,
  ) {
    // No response body: it can echo the code or a token.
    super(`Cashfree OAuth ${op} failed with HTTP ${status}`);
    this.name = "CashfreeOauthError";
  }
}

export type CashfreeTokens = {
  accessToken: string;
  refreshToken: string;
  merchantId: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
};

export const CASHFREE_MERCHANT_ID_RE = /^[A-Za-z0-9_-]{3,64}$/;

/** Cashfree's token response → our shape. Throws on anything missing or malformed. */
export function parseCashfreeTokenResponse(json: unknown, now: Date = new Date()): CashfreeTokens {
  const o = (json ?? {}) as Record<string, unknown>;
  const accessToken = typeof o.access_token === "string" ? o.access_token : "";
  const refreshToken = typeof o.refresh_token === "string" ? o.refresh_token : "";
  const merchantId = typeof o.merchant_id === "string" ? o.merchant_id : typeof o.merchant_id === "number" ? String(o.merchant_id) : "";
  const expiresIn = typeof o.expires_in === "number" && Number.isFinite(o.expires_in) ? o.expires_in : 0;
  if (accessToken.length < 16 || refreshToken.length < 16 || !CASHFREE_MERCHANT_ID_RE.test(merchantId) || expiresIn <= 0) {
    throw new CashfreeOauthError(502, "token.parse");
  }
  return {
    accessToken,
    refreshToken,
    merchantId,
    accessExpiresAt: new Date(now.getTime() + expiresIn * 1000),
    refreshExpiresAt: new Date(now.getTime() + REFRESH_TOKEN_LIFETIME_MS),
  };
}

async function partnerRequest(
  cfg: CashfreeConfig,
  path: string,
  op: string,
  init: { method: "GET" | "POST"; body?: Record<string, string>; apiVersion?: string; withSecret?: boolean },
): Promise<{ status: number; json: unknown }> {
  const controller = new AbortController();
  const run = async () => {
    const res = await fetch(`${partnersBase(cfg.mode)}${path}`, {
      method: init.method,
      headers: {
        "x-partner-apikey": cfg.apiKey,
        "oauth-client-id": cfg.clientId,
        // Token calls carry the client secret too (assumption to confirm in sandbox:
        // the docs show only the two headers above; an extra header is harmless).
        ...(init.withSecret ? { "oauth-client-secret": cfg.clientSecret } : {}),
        ...(init.apiVersion ? { "x-api-version": init.apiVersion } : {}),
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        Accept: "application/json",
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
      cache: "no-store",
    });
    const ok = res.status >= 200 && res.status < 300;
    return { status: res.status, json: ok ? ((await res.json().catch(() => null)) as unknown) : null };
  };
  try {
    return await withTimeout(run(), TIMEOUT_MS, `cashfree-oauth.${op}`);
  } finally {
    controller.abort();
  }
}

/** A one-hour consent link for this flow's `state`. */
export async function createAuthLink(cfg: CashfreeConfig, state: string): Promise<string> {
  const { status, json } = await partnerRequest(cfg, "/oauth/auth_link", "auth_link", {
    method: "POST",
    body: { response_type: "code", scope: "read_write", state },
  });
  if (status < 200 || status >= 300) throw new CashfreeOauthError(status, "auth_link");
  const link = (json as { auth_link?: unknown } | null)?.auth_link;
  if (typeof link !== "string" || !link.startsWith("https://")) throw new CashfreeOauthError(502, "auth_link.parse");
  return link;
}

export async function exchangeCashfreeCode(cfg: CashfreeConfig, code: string): Promise<CashfreeTokens> {
  const { status, json } = await partnerRequest(cfg, "/oauth/token", "token.code", {
    method: "POST",
    body: { grant_type: "authorization_code", code },
    withSecret: true,
  });
  if (status < 200 || status >= 300) throw new CashfreeOauthError(status, "token.code");
  return parseCashfreeTokenResponse(json);
}

export async function refreshCashfreeTokens(cfg: CashfreeConfig, refreshToken: string): Promise<CashfreeTokens> {
  const { status, json } = await partnerRequest(cfg, "/oauth/token", "token.refresh", {
    method: "POST",
    body: { grant_type: "refresh_token", refresh_token: refreshToken },
    withSecret: true,
  });
  if (status < 200 || status >= 300) throw new CashfreeOauthError(status, "token.refresh");
  return parseCashfreeTokenResponse(json);
}

/** Best effort: the seller is disconnected on our side whatever Cashfree answers. */
export async function revokeCashfreeMerchant(cfg: CashfreeConfig, merchantId: string): Promise<boolean> {
  if (!CASHFREE_MERCHANT_ID_RE.test(merchantId)) return false;
  try {
    const { status } = await partnerRequest(cfg, `/oauth/${encodeURIComponent(merchantId)}/revoke`, "revoke", {
      method: "POST",
    });
    return status >= 200 && status < 300;
  } catch {
    return false;
  }
}

/**
 * Whether the linked account can take payments yet: `ACTIVE`, or `CREATED` while
 * its onboarding (KYC) isn't finished. Null when Cashfree didn't say (the caller
 * then treats the account as usable and lets order creation be the judge).
 */
export async function cashfreeMerchantActive(cfg: CashfreeConfig, merchantId: string): Promise<boolean | null> {
  if (!CASHFREE_MERCHANT_ID_RE.test(merchantId)) return null;
  try {
    const { status, json } = await partnerRequest(cfg, `/merchants/${encodeURIComponent(merchantId)}`, "merchant.status", {
      method: "GET",
      apiVersion: "2023-01-01",
    });
    if (status < 200 || status >= 300) return null;
    const onboarding = (json as { onboarding_status?: unknown } | null)?.onboarding_status;
    if (typeof onboarding !== "string") return null;
    return onboarding.toUpperCase() === "ACTIVE";
  } catch {
    return null;
  }
}
