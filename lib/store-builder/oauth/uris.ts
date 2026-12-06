/**
 * Redirect URIs and the RFC 8707 `resource`, pure.
 *
 * Redirect URIs: registration accepts https on an allowlisted host (exact host, default port) or
 * RFC 8252 loopback (`http://localhost|127.0.0.1|[::1]:<port>/…`). At authorize, the requested URI
 * must equal a registered one byte for byte; the only latitude is the port of a loopback URI.
 * An unknown or mismatched URI never gets a redirect (error page), so this is no open redirector.
 */
import { allowedRedirectHosts, REDIRECT_URI_MAX } from "@/lib/store-builder/oauth/config";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parse(raw: string): URL | null {
  if (!raw || raw.length > REDIRECT_URI_MAX) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000- \u007f\\]/.test(raw)) return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function isLoopbackUrl(u: URL): boolean {
  return u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname);
}

/** May a client register this redirect URI? */
export function redirectUriAllowed(raw: string, hosts: Set<string> = allowedRedirectHosts()): boolean {
  const u = parse(raw);
  if (!u || u.hash || raw.includes("#") || u.username || u.password) return false;
  if (isLoopbackUrl(u)) return true;
  return u.protocol === "https:" && u.port === "" && hosts.has(u.hostname);
}

/** The registered URI the request names, or null. Exact match; loopback ignores the port only. */
export function matchRedirectUri(registered: readonly string[], requested: string): string | null {
  if (registered.includes(requested)) return requested;
  const req = parse(requested);
  if (!req || !isLoopbackUrl(req) || req.hash) return null;
  for (const r of registered) {
    const reg = parse(r);
    if (
      reg &&
      isLoopbackUrl(reg) &&
      reg.hostname === req.hostname &&
      reg.pathname === req.pathname &&
      reg.search === req.search
    ) {
      return requested;
    }
  }
  return null;
}

/** Host shown on the consent screen ("claude.ai", "localhost:6274"). */
export function redirectHostLabel(raw: string): string {
  const u = parse(raw);
  return u ? u.host : "";
}

/**
 * RFC 8707 canonical form: lowercase scheme and host (URL does that), no fragment, no trailing slash
 * on the path. Null when it isn't an absolute http(s) URL.
 */
export function canonicalResource(raw: string): string | null {
  const u = parse(raw);
  if (!u || u.hash || u.username || u.password) return null;
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : "";
  return `${u.protocol}//${u.host}${path}${u.search}`;
}

export function resourceMatches(raw: string, expected: string): boolean {
  const a = canonicalResource(raw);
  return a !== null && a === canonicalResource(expected);
}

/** `redirectUri` + query params (existing query kept). Used for every authorization response. */
export function withQuery(redirectUri: string, params: Record<string, string | undefined>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) u.searchParams.set(k, v);
  }
  return u.toString();
}
