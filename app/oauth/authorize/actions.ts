"use server";

import { redirect } from "next/navigation";

import { requireUser } from "@/lib/auth";
import { roleCanHoldApiKeys } from "@/lib/store-builder/api-keys";
import { AUTHORIZE_FIELDS, authorizationResponseUrl, authorizeParamsFrom, checkAuthorizeRequest } from "@/lib/store-builder/oauth/authorize";
import { resolveClient } from "@/lib/store-builder/oauth/cimd-server";
import { mcpResourceUrl, oauthIssuer } from "@/lib/store-builder/oauth/config";
import { logOAuth, oauthConsentRateLimit } from "@/lib/store-builder/oauth/http";
import { grantConsent, OAuthConsentError } from "@/lib/store-builder/oauth/tokens-server";

/**
 * Allow / Cancel on /oauth/authorize. The only place an OAuth code is ever issued: the signed-in
 * user's press, in their own browser session (Next.js checks the Origin of every server action).
 * Nothing in the form is trusted: the request is checked again from scratch, and the user is the
 * session's, never a form field.
 */

function authorizePath(params: Record<string, string | undefined>, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams();
  for (const f of AUTHORIZE_FIELDS) {
    const v = params[f];
    if (v !== undefined) q.set(f, v);
  }
  for (const [k, v] of Object.entries(extra)) q.set(k, v);
  return `/oauth/authorize?${q.toString()}`;
}

/** Not exported: every export of a "use server" file is a callable action. */
async function sessionUser() {
  try {
    const { user } = await requireUser();
    return user;
  } catch {
    return null;
  }
}

export async function consentAction(formData: FormData): Promise<void> {
  const params = authorizeParamsFrom((name) => {
    const v = formData.get(name);
    return typeof v === "string" ? v : undefined;
  });
  const decision = formData.get("decision");
  const issuer = oauthIssuer();

  const resolved = await resolveClient(params.client_id);
  // A CIMD document that can't be loaded: back to the page, which says so.
  if (resolved.kind === "unavailable") redirect(authorizePath(params));
  const client = resolved.kind === "ok" ? resolved.client : null;
  const check = checkAuthorizeRequest(params, client, { issuer, resource: mcpResourceUrl() });
  if (check.kind === "invalid") redirect(authorizePath(params));
  if (check.kind === "redirect_error") redirect(check.url);
  const req = check.request;

  const user = await sessionUser();
  if (!user) redirect(`/sign-in?callbackUrl=${encodeURIComponent(authorizePath(params))}`);

  const denied = (description: string) =>
    authorizationResponseUrl(req.redirectUri, issuer, { error: "access_denied", error_description: description, state: req.state });

  if (decision !== "allow") {
    logOAuth("oauth_consent_denied", { clientId: req.clientId });
    redirect(denied("The user declined."));
  }
  if (!roleCanHoldApiKeys(user.role)) {
    logOAuth("oauth_consent_refused_role", { clientId: req.clientId });
    redirect(denied("This account can't connect apps."));
  }

  const limit = await oauthConsentRateLimit.check(user.id);
  if (!limit.ok) redirect(authorizePath(params, { notice: "slow_down" }));

  let code: string;
  try {
    code = await grantConsent(user, client!, req);
  } catch (err) {
    if (err instanceof OAuthConsentError) redirect(authorizePath(params, { notice: "too_many" }));
    throw err;
  }
  logOAuth("oauth_consent_granted", { clientId: req.clientId });
  redirect(authorizationResponseUrl(req.redirectUri, issuer, { code, state: req.state }));
}
