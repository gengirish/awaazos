/**
 * Checks an authorization request (GET /oauth/authorize and the consent action), pure.
 *
 * Order matters (RFC 6749 §4.1.2.1): an unknown client or a redirect URI that isn't registered is
 * an error PAGE, never a redirect. Only once both are known good are the other errors sent back to
 * the client as `?error=…&state=…&iss=…`. Every authorization response carries `iss` (RFC 9207),
 * which ChatGPT requires.
 */
import { isValidCodeChallenge } from "@/lib/store-builder/oauth/crypto";
import { OAUTH_SCOPES, STATE_MAX } from "@/lib/store-builder/oauth/config";
import { canonicalResource, matchRedirectUri, resourceMatches, withQuery } from "@/lib/store-builder/oauth/uris";

export type AuthorizeParams = Readonly<Record<string, string | undefined>>;

export type KnownClient = { clientId: string; name: string; redirectUris: readonly string[] };

export type ValidAuthorizeRequest = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string | undefined;
  scopes: string[];
  resource: string;
};

export type AuthorizeCheck =
  | { kind: "invalid"; message: string }
  | { kind: "redirect_error"; url: string }
  | { kind: "ok"; request: ValidAuthorizeRequest };

/** The fields of an authorization request, read from a query string or a form. */
export const AUTHORIZE_FIELDS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "state",
  "scope",
  "resource",
] as const;

export function authorizeParamsFrom(get: (name: string) => string | null | undefined): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const f of AUTHORIZE_FIELDS) {
    const v = get(f);
    if (typeof v === "string") out[f] = v;
  }
  return out;
}

/** An authorization response to `redirectUri` (success or error), always with `iss`. */
export function authorizationResponseUrl(
  redirectUri: string,
  issuer: string,
  params: { code?: string; error?: string; error_description?: string; state?: string },
): string {
  return withQuery(redirectUri, { ...params, iss: issuer });
}

export function checkAuthorizeRequest(
  params: AuthorizeParams,
  client: KnownClient | null,
  ctx: { issuer: string; resource: string },
): AuthorizeCheck {
  if (!params.client_id || !client || client.clientId !== params.client_id) {
    return { kind: "invalid", message: "This app is not registered with us. Remove the connector and add it again." };
  }

  // No redirect_uri: allowed only when exactly one is registered (RFC 6749 §3.1.2.3).
  const requested = params.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
  const redirectUri = requested ? matchRedirectUri(client.redirectUris, requested) : null;
  if (!redirectUri) {
    return { kind: "invalid", message: "The return address this app gave doesn't match the one it registered." };
  }

  const state = params.state;
  if (state !== undefined && state.length > STATE_MAX) {
    return { kind: "invalid", message: "The request is too long." };
  }
  const fail = (error: string, description: string): AuthorizeCheck => ({
    kind: "redirect_error",
    url: authorizationResponseUrl(redirectUri, ctx.issuer, { error, error_description: description, state }),
  });

  if (params.response_type !== "code") return fail("unsupported_response_type", "Only response_type=code is supported.");
  if (params.code_challenge_method !== "S256") return fail("invalid_request", "PKCE with code_challenge_method=S256 is required.");
  if (!params.code_challenge || !isValidCodeChallenge(params.code_challenge)) {
    return fail("invalid_request", "code_challenge must be a base64url SHA-256 (43 characters).");
  }

  const asked = (params.scope ?? "").split(" ").filter((s) => s.length > 0);
  const scopes = asked.length === 0 ? [...OAUTH_SCOPES] : asked;
  if (scopes.some((s) => !OAUTH_SCOPES.includes(s))) {
    return fail("invalid_scope", `Supported scopes: ${OAUTH_SCOPES.join(" ")}.`);
  }

  // RFC 8707: the token's audience. Absent → our MCP server, the only resource we protect.
  const resource = params.resource ?? ctx.resource;
  if (!resourceMatches(resource, ctx.resource)) {
    return fail("invalid_target", `This server issues tokens only for ${ctx.resource}.`);
  }

  return {
    kind: "ok",
    request: {
      clientId: client.clientId,
      redirectUri,
      codeChallenge: params.code_challenge,
      state,
      scopes: [...new Set(scopes)],
      resource: canonicalResource(resource)!,
    },
  };
}
