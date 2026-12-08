/**
 * OAuth for the store-builder MCP server: the fixed values (issuer, resource, lifetimes, scopes,
 * allowlists). Pure. Plan and decisions: docs/STORE_BUILDER_MCP_OAUTH_PLAN.md.
 *
 * The issuer is our own site origin from env (`siteOrigin`: CANONICAL_HOST, else AUTH_URL /
 * NEXT_PUBLIC_APP_URL), never the request's Host header. The MCP resource is `<issuer>/api/mcp`,
 * which is the URL a person types into claude.ai or ChatGPT.
 */
import { siteOrigin } from "@/lib/canonical-host";
import { SCOPE_DEMO_STORE_CREATE } from "@/lib/store-builder/types";

type Env = Readonly<Record<string, string | undefined>>;

/** Every scope an OAuth client may ask for. No openid / email / profile / offline_access: we are not an OIDC provider. */
export const OAUTH_SCOPES: readonly string[] = [SCOPE_DEMO_STORE_CREATE];

export const CODE_TTL_MS = 60_000;
export const ACCESS_TOKEN_TTL_MS = 60 * 60_000;
/** Sliding: every refresh issues a new refresh token good for this long. */
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60_000;
/** A DCR client that never finished a sign-in is deleted by the retention cron after this. */
export const UNUSED_CLIENT_TTL_MS = 30 * 24 * 60 * 60_000;
/** Live OAuth connections one user may hold (API keys have their own cap). */
export const MAX_ACTIVE_OAUTH_CONNECTIONS_PER_USER = 10;

export const CLIENT_NAME_MAX = 100;
export const MAX_REDIRECT_URIS = 5;
export const REDIRECT_URI_MAX = 512;
export const STATE_MAX = 1024;

export function oauthIssuer(env: Env = process.env): string {
  return siteOrigin(env);
}

export function mcpResourceUrl(env: Env = process.env): string {
  return `${oauthIssuer(env)}/api/mcp`;
}

/** Protected-resource metadata for /api/mcp (RFC 9728 path-suffixed form), named in the 401 header. */
export function protectedResourceMetadataUrl(env: Env = process.env): string {
  return `${oauthIssuer(env)}/.well-known/oauth-protected-resource/api/mcp`;
}

export const OAUTH_PATHS = {
  authorize: "/oauth/authorize",
  token: "/api/oauth/token",
  register: "/api/oauth/register",
  revoke: "/api/oauth/revoke",
} as const;

/** Redirect hosts DCR accepts over https (exact host match), besides loopback. `MCP_OAUTH_REDIRECT_HOSTS`, comma-separated. */
export function allowedRedirectHosts(env: Env = process.env): Set<string> {
  const raw = env.MCP_OAUTH_REDIRECT_HOSTS ?? "claude.ai,chatgpt.com";
  return new Set(
    raw
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter((h) => h.length > 0),
  );
}

/**
 * Hosts whose Client ID Metadata Documents we fetch (CIMD: the client_id is an https URL on one of
 * them). `MCP_OAUTH_CIMD_HOSTS`, comma-separated; exact host match, no subdomains.
 */
export function allowedCimdHosts(env: Env = process.env): Set<string> {
  const raw = env.MCP_OAUTH_CIMD_HOSTS ?? "claude.ai,chatgpt.com";
  return new Set(
    raw
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter((h) => h.length > 0),
  );
}

/** The longest client_id we store or look up (a CIMD URL included). */
export const CLIENT_ID_MAX = 512;
/** A metadata document past this is refused (the CIMD draft recommends 5 KB). */
export const CIMD_MAX_BYTES = 5 * 1024;
export const CIMD_FETCH_TIMEOUT_MS = 5_000;
/** How long a fetched document is used: its Cache-Control max-age, clamped to [min, max]; default when it sends none. */
export const CIMD_CACHE_MIN_MS = 5 * 60_000;
export const CIMD_CACHE_MAX_MS = 24 * 60 * 60_000;
export const CIMD_CACHE_DEFAULT_MS = 60 * 60_000;

