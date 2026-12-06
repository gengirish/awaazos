/**
 * POST /api/oauth/register — Dynamic Client Registration (RFC 7591) for the store-builder MCP
 * OAuth server. Anonymous by design (claude.ai registers before anyone signs in), so: 10 an hour
 * per IP, public clients only, redirect URIs only on allowlisted hosts or loopback
 * (lib/store-builder/oauth/clients-server.ts). Registering grants nothing: a person still signs in
 * and consents on /oauth/authorize.
 */
import { OAuthRegistrationError, registerClient } from "@/lib/store-builder/oauth/clients-server";
import { corsPreflight, logOAuth, oauthError, oauthJson, oauthRegisterRateLimit, rateLimited } from "@/lib/store-builder/oauth/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 16 * 1024;

export async function POST(req: Request): Promise<Response> {
  const limited = await rateLimited(oauthRegisterRateLimit, req);
  if (limited) return limited;

  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return oauthError("invalid_client_metadata", "Registration body too large.", 413);
  }
  let body: unknown;
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) return oauthError("invalid_client_metadata", "Registration body too large.", 413);
    body = JSON.parse(text);
  } catch {
    return oauthError("invalid_client_metadata", "Send the client metadata as JSON.");
  }

  try {
    const client = await registerClient(body);
    logOAuth("oauth_client_registered", { clientId: client.client_id, redirects: client.redirect_uris.length });
    return oauthJson(client, 201);
  } catch (err) {
    if (err instanceof OAuthRegistrationError) {
      logOAuth("oauth_client_register_refused", { error: err.error });
      return oauthError(err.error, err.description);
    }
    logOAuth("oauth_client_register_failed", { error: err instanceof Error ? err.name : "unknown" });
    return oauthError("server_error", "Internal server error", 500);
  }
}

export function OPTIONS(): Response {
  return corsPreflight();
}
