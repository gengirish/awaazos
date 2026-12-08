/**
 * Client ID Metadata Documents (CIMD, draft-ietf-oauth-client-id-metadata-document-03), pure: is
 * this client_id a metadata URL we will fetch, is the fetched document acceptable, and how long may
 * we use it. The fetch itself is cimd-server.ts.
 *
 * ChatGPT and Claude Code publish one (https://chatgpt.com/oauth/client.json,
 * https://claude.ai/oauth/claude-code-client-metadata) and use it instead of DCR once the AS metadata
 * says `client_id_metadata_document_supported: true`. We are public-client only: a document must
 * allow `none` (ChatGPT's lists `none` and `private_key_jwt`; the draft has the AS pick from the
 * overlap), and we never verify a client assertion.
 */
import {
  allowedCimdHosts,
  CIMD_CACHE_DEFAULT_MS,
  CIMD_CACHE_MAX_MS,
  CIMD_CACHE_MIN_MS,
  CLIENT_ID_MAX,
  CLIENT_NAME_MAX,
  MAX_REDIRECT_URIS,
} from "@/lib/store-builder/oauth/config";
import { redirectUriAllowed } from "@/lib/store-builder/oauth/uris";

/** Looks like a CIMD client_id (an https URL), as opposed to a DCR `awzc_…` id. Says nothing about whether we accept it. */
export function isUrlClientId(clientId: string): boolean {
  return clientId.startsWith("https://");
}

/**
 * The URL to fetch for a CIMD client_id, or null when we won't. Draft §3: https, a path other than
 * "/", no userinfo, dot segments or fragment (and no query, a SHOULD NOT we enforce). Ours on top:
 * the host is on MCP_OAUTH_CIMD_HOSTS and the port is the default, so the allowlist is the trust root.
 * The id must already be in the form URL would print it: compared as a plain string, never normalised.
 */
export function cimdFetchUrl(clientId: string, hosts: Set<string> = allowedCimdHosts()): URL | null {
  if (!clientId || clientId.length > CLIENT_ID_MAX || !isUrlClientId(clientId)) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000- \u007f\\#?]/.test(clientId)) return null;
  let u: URL;
  try {
    u = new URL(clientId);
  } catch {
    return null;
  }
  if (u.href !== clientId) return null; // dot segments, case, default port, percent-encoding: all refused, not fixed up
  if (u.username || u.password || u.port !== "" || u.search || u.hash) return null;
  if (u.pathname === "/" || u.pathname.split("/").some((seg) => seg === "." || seg === "..")) return null;
  if (!hosts.has(u.hostname)) return null;
  return u;
}

export type CimdClient = { name: string; redirectUris: string[]; clientUri: string | null };

export type CimdValidation = { ok: true; client: CimdClient } | { ok: false; reason: string };

function stringArray(v: unknown): string[] | null | undefined {
  if (v === undefined) return undefined;
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null;
}

/**
 * Checks a fetched document against draft §4–6 and our policy. `reason` is for our log and the error
 * page, never the document's own text.
 */
export function validateCimdDocument(doc: unknown, clientId: string, redirectHosts?: Set<string>): CimdValidation {
  const fail = (reason: string): CimdValidation => ({ ok: false, reason });
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return fail("not a JSON object");
  const d = doc as Record<string, unknown>;

  if (d.client_id !== clientId) return fail("client_id does not match the document URL");
  if ("client_secret" in d || "client_secret_expires_at" in d) return fail("has a client secret");
  if ("jwks" in d && "jwks_uri" in d) return fail("has both jwks and jwks_uri");

  // Client authentication (draft §5): the plural list wins; the singular must be in it; neither → none.
  const methods = stringArray(d.token_endpoint_auth_methods_supported);
  const single = d.token_endpoint_auth_method;
  if (methods === null || (single !== undefined && typeof single !== "string")) return fail("bad token_endpoint_auth_method(s)");
  if (methods && typeof single === "string" && !methods.includes(single)) return fail("token_endpoint_auth_method not in the supported list");
  const offered = methods ?? (typeof single === "string" ? [single] : ["none"]);
  if (offered.some((m) => m.startsWith("client_secret"))) return fail("offers a shared-secret auth method");
  if (!offered.includes("none")) return fail("does not allow token_endpoint_auth_method none");

  // grant_types / response_types: the overlap with ours must be usable (RFC 7591 defaults when absent).
  const grants = stringArray(d.grant_types);
  const responses = stringArray(d.response_types);
  if (grants === null || responses === null) return fail("bad grant_types or response_types");
  if (!(grants ?? ["authorization_code"]).includes("authorization_code")) return fail("no authorization_code grant");
  if (!(responses ?? ["code"]).includes("code")) return fail("no code response type");

  const uris = stringArray(d.redirect_uris);
  if (!uris || uris.length === 0 || uris.length > MAX_REDIRECT_URIS) return fail(`redirect_uris must list 1 to ${MAX_REDIRECT_URIS}`);
  if (uris.some((u) => !redirectUriAllowed(u, redirectHosts))) return fail("a redirect URI is not on the allowlist");

  const rawName = typeof d.client_name === "string" ? d.client_name : "";
  // eslint-disable-next-line no-control-regex
  const name = rawName.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, CLIENT_NAME_MAX) || new URL(clientId).hostname;
  const clientUri = typeof d.client_uri === "string" && /^https:\/\//.test(d.client_uri) && d.client_uri.length <= 512 ? d.client_uri : null;

  // logo_uri is not kept: the draft says a displayed logo must be fetched and served by us; we show none.
  return { ok: true, client: { name, redirectUris: [...new Set(uris)], clientUri } };
}

/** How long to use a document: Cache-Control max-age clamped to [5 min, 24 h]; no-store/no-cache → the minimum; none → 1 h. */
export function cimdCacheLifetimeMs(cacheControl: string | null | undefined): number {
  const cc = (cacheControl ?? "").toLowerCase();
  if (/(^|[\s,])(no-store|no-cache)([\s,=]|$)/.test(cc)) return CIMD_CACHE_MIN_MS;
  const m = /(^|[\s,])max-age\s*=\s*"?(\d+)"?/.exec(cc);
  if (!m) return CIMD_CACHE_DEFAULT_MS;
  return Math.min(CIMD_CACHE_MAX_MS, Math.max(CIMD_CACHE_MIN_MS, Number(m[2]) * 1000));
}
