import type { NextAuthConfig } from "next-auth";
import type { UserRole } from "@prisma/client";

import { canonicalHostFrom, flagOn, legacyHostRedirect } from "@/lib/canonical-host";

/** PWA files fetched by the browser without a session (also excluded in the middleware matcher). */
const PUBLIC_PWA_FILES = new Set([
  "/sw.js",
  "/offline.html",
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
  "/badge-72.png",
  // The site's link-preview card (app/opengraph-image.png): fetched by WhatsApp / Instagram crawlers.
  "/opengraph-image.png",
]);

/**
 * Read by search engines without a session (app/robots.ts, app/sitemap.xml/route.ts). Also excluded
 * in the middleware matcher, so no Auth.js cookie stops the CDN caching them; listed here too in
 * case the matcher ever lets them through.
 */
const PUBLIC_CRAWLER_FILES = new Set(["/robots.txt", "/sitemap.xml"]);

/**
 * First path segment of every page of the signed-in app: `app/(vendor)`, `app/(onboarding)`,
 * `app/(print)`, `app/admin` and `app/home`. A signed-out visit to one of these goes to /sign-in.
 * A path that is neither public nor listed here is left to the router, so a URL that matches no
 * page is a real 404, not a sign-in redirect (a crawler would read every dead link as a sign-in
 * page). `lib/__tests__/auth-config-paths.test.ts` fails when a top-level folder under `app/` is
 * in neither list, so a new section can't be left open by forgetting it here.
 */
export const SIGNED_IN_SECTIONS: ReadonlySet<string> = new Set([
  // app/(vendor)
  "analytics",
  "drops",
  "help",
  "menu",
  "orders",
  "pos",
  "settings",
  "store",
  "transactions",
  // app/(onboarding)
  "onboarding",
  // app/(print)
  "receipts",
  "admin",
  "home",
  // app/approve: the store-builder owner approval screen (lib/store-builder/approvals-server.ts).
  // The page also checks the session itself and 404s for anyone but the draft's owner.
  "approve",
  // app/claim-store: a signed-in merchant verifies and claims a store-builder demo store
  // (lib/demo-claim-verify-server.ts). The page 404s unless the store is still claimable.
  "claim-store",
  // app/partner: a partner's own page (lib/affiliate.ts rule 10). 404s for an account with no partner.
  "partner",
]);

export function isSignedInSection(pathname: string): boolean {
  return SIGNED_IN_SECTIONS.has(pathname.split("/")[1] ?? "");
}

/**
 * The /sign-in URL for a signed-out visit to a signed-in page, coming back to the same path and query.
 * Auth.js's own redirect (what `authorized()` returning false does) passes `request.nextUrl.href`, an
 * absolute URL, which `safeCallbackPath` (lib/home.ts) refuses as a possible open redirect, so every
 * deep link (an /approve link, /orders?drop=…) landed on home after sign-in. This passes a relative one.
 */
export function signInRedirectUrl(nextUrl: URL): string {
  const signIn = new URL("/sign-in", nextUrl);
  signIn.searchParams.set("callbackUrl", `${nextUrl.pathname}${nextUrl.search}`);
  return signIn.toString();
}

export function isPublicPath(pathname: string): boolean {
  if (pathname === "/") return true;
  if (PUBLIC_PWA_FILES.has(pathname)) return true;
  if (PUBLIC_CRAWLER_FILES.has(pathname)) return true;
  if (pathname === "/sign-in" || pathname.startsWith("/sign-in/")) return true;
  if (pathname === "/sign-up" || pathname.startsWith("/sign-up/")) return true;
  if (pathname === "/forgot-password" || pathname.startsWith("/forgot-password/")) return true;
  if (pathname === "/reset-password" || pathname.startsWith("/reset-password/")) return true;
  // Demo-store claim links (/claim/<token>). The page shows nothing unless the
  // token matches an unused, unexpired DemoHandover.
  if (pathname.startsWith("/claim/")) return true;
  // Platform-admin invite links (/admin-invite/<token>). Same rule: the page
  // shows nothing unless the token matches an unused, unexpired AdminInvite.
  if (pathname.startsWith("/admin-invite/")) return true;
  // A partner's sign-in links (/partner-invite/<token>, lib/partner-login-server.ts). Same rule.
  if (pathname.startsWith("/partner-invite/")) return true;
  if (pathname === "/pricing" || pathname.startsWith("/pricing/")) return true;
  // Comparison pages (/compare/counter-billing): static marketing, data in lib/compare-counter-billing.ts.
  if (pathname === "/compare" || pathname.startsWith("/compare/")) return true;
  // The public seller survey: it collects answers and shows nothing back.
  if (pathname === "/survey") return true;
  // "Make my demo store" (docs/TRY_STORE.md): no account by design; 404s while TRY_STORE_ENABLED is off.
  // Under it: /try/keep/<slug> (404 unless the viewer made that store) and /try/share/<slug> (a counted redirect).
  if (pathname === "/try" || pathname.startsWith("/try/")) return true;
  // The one-offer landing page for ads and bio links (app/offer/page.tsx): its only link is /try, same flag.
  if (pathname === "/offer") return true;
  // Contact page: our details and a form that emails us (lib/contact-message.ts).
  if (pathname === "/contact") return true;
  // A pain-point Reel's own page (lib/pain-reels.ts): demo films, linked from the landing page.
  if (pathname.startsWith("/v/")) return true;
  // A partner's link (/go/<code>, lib/affiliate.ts): sets a cookie and redirects; reads nothing.
  if (pathname.startsWith("/go/")) return true;
  // The partner terms (lib/partner-terms.ts): public so a partner can read them before signing in.
  if (pathname === "/partner-terms") return true;
  // Privacy, terms, refund, DPDP rights — linked from the public footer.
  if (pathname === "/legal" || pathname.startsWith("/legal/")) return true;
  // Public vendor storefronts. Opt-in per vendor: the route itself 404s unless
  // VendorSettings.publishStorefront is true, so this allowlist exposes nothing
  // on its own.
  if (pathname.startsWith("/s/")) return true;
  // Community pages (/c/<slug>): links to stores that accepted a listing.
  // They list only published stores, so this exposes nothing on its own.
  if (pathname.startsWith("/c/")) return true;
  // Customer receipt pages (/r/<token>). The route 404s unless the token
  // matches a Receipt.publicToken, so this allowlist exposes nothing on its own.
  if (pathname.startsWith("/r/")) return true;
  // Rider "Delivered" links (/d/<token>). The route 404s unless the token
  // matches a Transaction.riderToken, so this allowlist exposes nothing on its own.
  if (pathname.startsWith("/d/")) return true;
  // Store-builder draft previews (/preview/<draftId>.<token>, lib/store-builder/preview-token.ts):
  // read-only, 404 unless the HMAC token matches an open, unexpired draft. Grants no approval.
  if (pathname.startsWith("/preview/")) return true;
  // Store-builder MCP OAuth (lib/store-builder/oauth/). /oauth/authorize checks the request before the
  // session (an invalid one gets an error page, signed in or not) and sends a signed-out visitor to
  // /sign-in itself. The page shows nothing and issues nothing without a signed-in SALES+ user's press of Allow.
  if (pathname === "/oauth" || pathname.startsWith("/oauth/")) return true;
  // OAuth discovery documents (also excluded in the middleware matcher, so the CDN caches them).
  if (pathname.startsWith("/.well-known/")) return true;
  // Storefront write paths (place order, submit UTR). Same opt-in gate: every
  // handler under /api/s/ 404s unless the vendor has publishStorefront = true.
  if (pathname.startsWith("/api/s/")) return true;
  if (pathname.startsWith("/api/auth")) return true;
  return false;
}

/**
 * Edge-safe Auth.js config — no Prisma, no Credentials provider.
 * Imported only by `middleware.ts` and spread into `lib/auth.ts`.
 */
export const authConfig = {
  pages: { signIn: "/sign-in" },
  providers: [],
  callbacks: {
    authorized({ auth, request }) {
      const pathname = request.nextUrl.pathname;
      // Domain move (lib/canonical-host.ts): does nothing until CANONICAL_HOST is set.
      // Runs before the session check, so a signed-out visitor on the old host
      // signs in on the new one instead of being sent to the old /sign-in first.
      const moveTo = legacyHostRedirect({
        host: request.headers.get("host"),
        method: request.method,
        pathname,
        search: request.nextUrl.search,
        canonicalHost: canonicalHostFrom(process.env.CANONICAL_HOST),
        redirectPos: flagOn(process.env.LEGACY_HOST_REDIRECT_POS),
      });
      if (moveTo) return Response.redirect(moveTo, 308);
      if (isPublicPath(pathname)) return true;
      // App Router API routes: let handlers return JSON 401/403/402. If middleware
      // returns false, Auth.js redirects to /sign-in; fetch() follows 302/307 and
      // the response body is HTML, so clients calling /api/ai/* get JSON parse errors.
      if (pathname.startsWith("/api/") && !pathname.startsWith("/api/auth")) {
        return true;
      }
      // /(vendor)/*, /onboarding, /admin, etc. — require session; signed out → /sign-in, then back here.
      // Not `return false`: Auth.js would send an absolute callbackUrl, which sign-in refuses (signInRedirectUrl).
      if (isSignedInSection(pathname)) {
        return auth?.user ? true : Response.redirect(signInRedirectUrl(request.nextUrl), 307);
      }
      // Anything else matches no page: let the router answer 404 instead of a sign-in redirect.
      return true;
    },
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id ?? token.sub ?? "";
        token.role = (user as { role?: UserRole }).role ?? "USER";
      }
      if (!token.id && token.sub) {
        token.id = token.sub;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = (token.id as string) ?? (token.sub as string);
        session.user.role = token.role as UserRole;
        // Surface the JWT issue time so Node-side guards can compare it to
        // User.passwordChangedAt. No DB access here — this file stays edge-safe.
        if (typeof token.iat === "number") {
          session.user.tokenIssuedAt = token.iat;
        }
      }
      return session;
    },
  },
} satisfies NextAuthConfig;
