import type { Metadata } from "next";
import { Link2, ShieldCheck } from "lucide-react";
import { redirect } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { requireUser } from "@/lib/auth";
import { BRAND_NAME } from "@/lib/brand";
import { roleCanHoldApiKeys } from "@/lib/store-builder/api-keys";
import {
  AUTHORIZE_FIELDS,
  authorizationResponseUrl,
  authorizeParamsFrom,
  checkAuthorizeRequest,
  type ValidAuthorizeRequest,
} from "@/lib/store-builder/oauth/authorize";
import { isUrlClientId } from "@/lib/store-builder/oauth/cimd";
import { resolveClient } from "@/lib/store-builder/oauth/cimd-server";
import { MAX_ACTIVE_OAUTH_CONNECTIONS_PER_USER, mcpResourceUrl, oauthIssuer } from "@/lib/store-builder/oauth/config";
import { redirectHostLabel } from "@/lib/store-builder/oauth/uris";

import { consentAction } from "./actions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const metadata: Metadata = {
  title: `Connect an app — ${BRAND_NAME}`,
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * /oauth/authorize: the consent screen of the store-builder MCP OAuth server
 * (lib/store-builder/oauth/, docs/STORE_BUILDER_MCP_OAUTH_PLAN.md). claude.ai or ChatGPT sends the
 * person here; signed in as a SALES+ user they allow it, and go back with a one-time code.
 *
 * The request is checked before anything is shown: an unknown client or redirect URI gets an error
 * page here and is never redirected to. A CIMD client (ChatGPT, Claude Code: client_id is a URL) is
 * read from its metadata document first (cimd-server.ts); if that can't be fetched, an error page too. Signed out → sign-in, which comes back here with the same
 * query. This path is public in middleware so that the request is checked before the session.
 */

type SearchParams = Record<string, string | string[] | undefined>;

function single(sp: SearchParams, name: string): string | undefined {
  const v = sp[name];
  return typeof v === "string" ? v : undefined;
}

async function sessionUser() {
  try {
    const { user } = await requireUser();
    return user;
  } catch {
    return null;
  }
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-awaaz-cream/40">
      <main id="main" className="mx-auto max-w-xl px-4 py-10 sm:px-6">
        <p className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{BRAND_NAME}</p>
        {children}
      </main>
    </div>
  );
}

function HiddenFields({ req, params }: { req: ValidAuthorizeRequest; params: Record<string, string | undefined> }) {
  return (
    <>
      {AUTHORIZE_FIELDS.map((f) => {
        const v = f === "redirect_uri" ? req.redirectUri : params[f];
        return v === undefined ? null : <input key={f} type="hidden" name={f} value={v} />;
      })}
    </>
  );
}

export default async function AuthorizePage(props: { searchParams: Promise<SearchParams> }) {
  const sp = await props.searchParams;
  // A parameter sent twice is a malformed request (RFC 6749 §3.1): treated as missing, so it fails below.
  const params = authorizeParamsFrom((name) => single(sp, name));
  const notice = single(sp, "notice");
  const issuer = oauthIssuer();

  const resolved = await resolveClient(params.client_id);
  if (resolved.kind === "unavailable") {
    return (
      <Shell>
        <h1 className="mt-1 font-display text-2xl font-bold text-awaaz-charcoal">We couldn’t check this app</h1>
        <Notice tone="danger" icon className="mt-6">
          Its details couldn’t be loaded from {new URL(params.client_id!).hostname}. Wait a minute, then connect again from the app.
        </Notice>
      </Shell>
    );
  }
  const client = resolved.kind === "ok" ? resolved.client : null;
  const check = checkAuthorizeRequest(params, client, { issuer, resource: mcpResourceUrl() });
  if (check.kind === "invalid") {
    return (
      <Shell>
        <h1 className="mt-1 font-display text-2xl font-bold text-awaaz-charcoal">This connection request isn’t valid</h1>
        <Notice tone="danger" icon className="mt-6">
          {check.message}
        </Notice>
      </Shell>
    );
  }
  if (check.kind === "redirect_error") redirect(check.url);
  const req = check.request;

  const user = await sessionUser();
  if (!user) {
    const q = new URLSearchParams();
    for (const f of AUTHORIZE_FIELDS) if (params[f] !== undefined) q.set(f, params[f]!);
    redirect(`/sign-in?callbackUrl=${encodeURIComponent(`/oauth/authorize?${q.toString()}`)}`);
  }

  const host = redirectHostLabel(req.redirectUri);
  const appName = client!.name;

  if (!roleCanHoldApiKeys(user.role)) {
    const back = authorizationResponseUrl(req.redirectUri, issuer, {
      error: "access_denied",
      error_description: "This account can't connect apps.",
      state: req.state,
    });
    return (
      <Shell>
        <h1 className="mt-1 font-display text-2xl font-bold text-awaaz-charcoal">This account can’t connect apps yet</h1>
        <p className="mt-4 text-awaaz-charcoal">
          Connecting an assistant to build stores is open to the {BRAND_NAME} team for now. You’re signed in as{" "}
          <span className="font-semibold">{user.email}</span>.
        </p>
        <a
          href={back}
          className="mt-6 inline-flex min-h-12 items-center rounded-md border border-border bg-background px-4 text-base font-semibold text-awaaz-charcoal hover:bg-muted"
        >
          Go back to {host}
        </a>
      </Shell>
    );
  }

  return (
    <Shell>
      <h1 className="mt-1 font-display text-2xl font-bold leading-tight text-awaaz-charcoal sm:text-3xl">
        Connect “{appName}” to {BRAND_NAME}?
      </h1>
      <p className="mt-3 flex items-center gap-2 text-sm text-awaaz-charcoal/80">
        <Link2 className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          After this you go back to <span className="font-semibold">{host}</span>. Only allow it if that’s where you
          started.
        </span>
      </p>
      {isUrlClientId(client!.clientId) ? (
        <p className="mt-1 text-sm text-muted-foreground">
          App details published by <span className="font-semibold text-awaaz-charcoal">{new URL(client!.clientId).hostname}</span>
        </p>
      ) : null}
      <p className="mt-1 text-sm text-muted-foreground">
        Signed in as <span className="font-semibold text-awaaz-charcoal">{user.email}</span>
      </p>

      {notice === "too_many" ? (
        <Notice tone="danger" icon role="alert" className="mt-6">
          You already have {MAX_ACTIVE_OAUTH_CONNECTIONS_PER_USER} connected apps. Disconnect one under Admin → Agent API
          keys, then try again.
        </Notice>
      ) : null}
      {notice === "slow_down" ? (
        <Notice tone="danger" icon role="alert" className="mt-6">
          Too many tries. Wait a minute, then try again.
        </Notice>
      ) : null}

      <section aria-labelledby="can-heading" className="mt-6 rounded-xl border border-border bg-background p-4">
        <h2 id="can-heading" className="font-semibold text-awaaz-charcoal">
          It will be able to
        </h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-awaaz-charcoal">
          <li>read the business details and photos you give it, and draft demo stores in your name;</li>
          <li>ask you to approve a draft, with a link you open here.</li>
        </ul>
        <h2 className="mt-4 flex items-center gap-2 font-semibold text-awaaz-charcoal">
          <ShieldCheck className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          It can’t
        </h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-awaaz-charcoal">
          <li>create a store unless you press Approve on {BRAND_NAME} yourself;</li>
          <li>see orders, payments or customers of any store.</li>
        </ul>
      </section>

      <p className="mt-4 text-sm text-muted-foreground">
        You can disconnect it any time under Admin → Agent API keys.
      </p>

      <form action={consentAction} className="mt-6 flex flex-col gap-3 sm:flex-row">
        <HiddenFields req={req} params={params} />
        <Button type="submit" name="decision" value="allow" size="lg" className="min-h-12 text-base">
          Allow
        </Button>
        <Button type="submit" name="decision" value="deny" variant="outline" size="lg" className="min-h-12 text-base">
          Cancel
        </Button>
      </form>
    </Shell>
  );
}
