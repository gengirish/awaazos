/**
 * HTTP glue for the OAuth endpoints (app/.well-known/**, app/api/oauth/**): discovery responses,
 * RFC 6749 error bodies, form parsing, rate limits. Logs client ids and outcomes only, never a
 * token, code, verifier or Authorization header.
 */
import { logger } from "@/lib/logger";
import { getClientIp, makeLimiter, type Limiter } from "@/lib/ratelimit";
import { DISCOVERY_HEADERS, OAUTH_CORS_HEADERS } from "@/lib/store-builder/oauth/metadata";

export const oauthRegisterRateLimit = makeLimiter({ name: "oauth-register", windowMs: 60 * 60_000, max: 10 });
export const oauthTokenRateLimit = makeLimiter({ name: "oauth-token", windowMs: 60_000, max: 60 });
export const oauthRevokeRateLimit = makeLimiter({ name: "oauth-revoke", windowMs: 60_000, max: 60 });
export const oauthConsentRateLimit = makeLimiter({ name: "oauth-consent", windowMs: 60_000, max: 30 });

export function discoveryResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: DISCOVERY_HEADERS });
}

export function corsPreflight(): Response {
  return new Response(null, { status: 204, headers: OAUTH_CORS_HEADERS });
}

export function oauthJson(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", Pragma: "no-cache", ...OAUTH_CORS_HEADERS, ...extra },
  });
}

export function oauthError(error: string, description: string, status = 400, extra: Record<string, string> = {}): Response {
  return oauthJson({ error, error_description: description }, status, extra);
}

/** 429 in OAuth error shape, or null when under the limit. */
export async function rateLimited(limiter: Limiter, req: Request): Promise<Response | null> {
  const r = await limiter.check(getClientIp(req));
  if (r.ok) return null;
  const retryAfterSec = Math.max(1, Math.ceil((r.resetAt - Date.now()) / 1000));
  return oauthError("slow_down", `Too many requests. Wait ${retryAfterSec} s and try again.`, 429, { "Retry-After": String(retryAfterSec) });
}

const MAX_FORM_BYTES = 8 * 1024;

/**
 * An `application/x-www-form-urlencoded` body (JSON accepted too, for lenient clients) as a flat
 * string map, or null when it is too big or unreadable. A Basic Authorization header's username is
 * taken as client_id when the body has none (we issue no secrets, so the password is ignored).
 */
export async function readForm(req: Request): Promise<Record<string, string> | null> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_FORM_BYTES) return null;
  let text: string;
  try {
    text = await req.text();
  } catch {
    return null;
  }
  if (text.length > MAX_FORM_BYTES) return null;

  const out: Record<string, string> = {};
  const type = (req.headers.get("content-type") ?? "").toLowerCase();
  if (type.includes("application/json")) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      for (const [k, v] of Object.entries(parsed)) if (typeof v === "string") out[k] = v;
    } catch {
      return null;
    }
  } else {
    for (const [k, v] of new URLSearchParams(text)) if (!(k in out)) out[k] = v;
  }

  if (!out.client_id) {
    const basic = /^basic\s+([A-Za-z0-9+/=]+)$/i.exec(req.headers.get("authorization") ?? "");
    if (basic) {
      const decoded = Buffer.from(basic[1], "base64").toString("utf8");
      const user = decoded.split(":")[0];
      try {
        if (user) out.client_id = decodeURIComponent(user);
      } catch {
        // Malformed escape: leave client_id unset, the grant then fails as invalid_request.
      }
    }
  }
  return out;
}

export function logOAuth(event: string, fields: Record<string, string | number | boolean | undefined> = {}): void {
  logger.info({ event, ...fields });
}
