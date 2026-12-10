/**
 * POST /api/oauth/revoke — token revocation (RFC 7009) for the store-builder MCP OAuth server.
 * Revokes the token's whole family (its access and refresh tokens). Always 200, so it says nothing
 * about whether a token existed. The connection itself stays; disconnect it in /admin/mcp-keys.
 */
import { corsPreflight, logOAuth, oauthError, oauthJson, oauthRevokeRateLimit, rateLimited, readForm } from "@/lib/store-builder/oauth/http";
import { revokeToken } from "@/lib/store-builder/oauth/tokens-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const limited = await rateLimited(oauthRevokeRateLimit, req);
  if (limited) return limited;
  const form = await readForm(req);
  if (!form) return oauthError("invalid_request", "Send an application/x-www-form-urlencoded body.");
  try {
    await revokeToken({ token: form.token, clientId: form.client_id });
  } catch (err) {
    logOAuth("oauth_revoke_failed", { error: err instanceof Error ? err.name : "unknown" });
    return oauthError("server_error", "Internal server error", 500);
  }
  return oauthJson({});
}

export function OPTIONS(): Response {
  return corsPreflight();
}
