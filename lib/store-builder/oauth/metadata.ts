/**
 * The two discovery documents, pure (built from env only, no database), served under
 * app/.well-known/ with a long CDN cache.
 *
 * - Protected-resource metadata (RFC 9728) for `<issuer>/api/mcp`. claude.ai requires `resource` to
 *   equal the MCP URL as typed, and uses only the first authorization server.
 * - Authorization-server metadata (RFC 8414). Both client registrations: CIMD
 *   (`client_id_metadata_document_supported`, which ChatGPT and Claude prefer; cimd-server.ts) and DCR.
 *   `none` must stay in `token_endpoint_auth_methods_supported`, or claude.ai won't use CIMD.
 */
import { BRAND_NAME } from "@/lib/brand";
import { mcpResourceUrl, OAUTH_PATHS, OAUTH_SCOPES, oauthIssuer } from "@/lib/store-builder/oauth/config";

type Env = Readonly<Record<string, string | undefined>>;

export function protectedResourceMetadata(env: Env = process.env) {
  return {
    resource: mcpResourceUrl(env),
    authorization_servers: [oauthIssuer(env)],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: `${BRAND_NAME} store builder`,
    resource_documentation: `${oauthIssuer(env)}/contact`,
  };
}

export function authorizationServerMetadata(env: Env = process.env) {
  const issuer = oauthIssuer(env);
  return {
    issuer,
    authorization_endpoint: `${issuer}${OAUTH_PATHS.authorize}`,
    token_endpoint: `${issuer}${OAUTH_PATHS.token}`,
    registration_endpoint: `${issuer}${OAUTH_PATHS.register}`,
    revocation_endpoint: `${issuer}${OAUTH_PATHS.revoke}`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...OAUTH_SCOPES],
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${issuer}/contact`,
  };
}

/** Headers for a discovery document: no cookies, cached at the CDN, readable by browser clients. */
export const DISCOVERY_HEADERS: Record<string, string> = {
  "Content-Type": "application/json",
  "Cache-Control": "public, max-age=3600, s-maxage=3600",
  "Access-Control-Allow-Origin": "*",
};

/** CORS for the token, register and revoke endpoints (public clients, no cookies involved). */
export const OAUTH_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};
