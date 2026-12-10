/**
 * POST /api/oauth/token — the store-builder MCP OAuth token endpoint (RFC 6749 §3.2, OAuth 2.1).
 * Public clients (no secret): authorization_code with PKCE S256, and refresh_token with rotation.
 * Errors are RFC 6749 §5.2 bodies. Never logs a code, token or verifier; client id and outcome only.
 */
import { corsPreflight, logOAuth, oauthError, oauthJson, oauthTokenRateLimit, rateLimited, readForm } from "@/lib/store-builder/oauth/http";
import { exchangeCode, OAuthTokenError, refreshTokens } from "@/lib/store-builder/oauth/tokens-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const limited = await rateLimited(oauthTokenRateLimit, req);
  if (limited) return limited;

  const form = await readForm(req);
  if (!form) return oauthError("invalid_request", "Send an application/x-www-form-urlencoded body.");
  const grantType = form.grant_type;
  // Public clients only (token_endpoint_auth_methods_supported: ["none"]). A client that authenticates
  // anyway, e.g. a CIMD client sending a private_key_jwt assertion, is refused, never half-trusted.
  if (form.client_assertion !== undefined || form.client_assertion_type !== undefined) {
    logOAuth("oauth_token_refused", { grant: grantType, clientId: form.client_id, error: "invalid_client" });
    return oauthError("invalid_client", "This server takes public clients only (token_endpoint_auth_method none).", 401);
  }

  try {
    if (grantType === "authorization_code") {
      const tokens = await exchangeCode({
        code: form.code,
        codeVerifier: form.code_verifier,
        redirectUri: form.redirect_uri,
        clientId: form.client_id,
        resource: form.resource,
      });
      logOAuth("oauth_token_issued", { grant: "authorization_code", clientId: form.client_id });
      return oauthJson(tokens);
    }
    if (grantType === "refresh_token") {
      const tokens = await refreshTokens({
        refreshToken: form.refresh_token,
        clientId: form.client_id,
        resource: form.resource,
        scope: form.scope,
      });
      logOAuth("oauth_token_issued", { grant: "refresh_token", clientId: form.client_id });
      return oauthJson(tokens);
    }
    return oauthError("unsupported_grant_type", "grant_type must be authorization_code or refresh_token.");
  } catch (err) {
    if (err instanceof OAuthTokenError) {
      logOAuth("oauth_token_refused", { grant: grantType, clientId: form.client_id, error: err.error });
      return oauthError(err.error, err.description, err.status);
    }
    logOAuth("oauth_token_failed", { grant: grantType, error: err instanceof Error ? err.name : "unknown" });
    return oauthError("server_error", "Internal server error", 500);
  }
}

export function OPTIONS(): Response {
  return corsPreflight();
}
