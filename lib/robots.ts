/**
 * robots.txt rules (docs/SEO_ROBOTS_SITEMAP_PLAN.md). Pure: `app/robots.ts` passes in the origin
 * and whether this deployment should be crawled at all.
 *
 * Rules:
 * 1. The seller app, admin and `/api/` are disallowed: they redirect a crawler to sign-in or answer
 *    JSON, so crawling them only wastes budget.
 * 2. Token pages (receipts `/r/`, rider links `/d/`, buyer orders `/s/<slug>/o/`, the buyer's
 *    account, claim and invite links, password reset) must never be crawled.
 * 3. Pages that carry `noindex` (`/c/`, `/survey`, `/s/<slug>/preorder/`, demo stores) are NOT
 *    disallowed: a crawler that may not fetch a page never sees its `noindex`, and a disallowed page
 *    linked from elsewhere can still be listed. They stay crawlable and drop out on their own.
 * 4. A Vercel deployment other than production disallows everything. Local and CI runs
 *    (no `VERCEL_ENV`) get the production rules, so tests see what Google sees.
 */
import type { MetadataRoute } from "next";

export const ROBOTS_DISALLOW: readonly string[] = [
  // Rule 1: the seller app (app/(vendor), app/(onboarding), app/(print), app/home) and admin.
  "/api/",
  "/admin",
  "/home",
  // The partner page, and its sign-in links below. A prefix: a public /partners page would need "/partner$".
  "/partner",
  "/onboarding",
  "/pos",
  "/orders",
  "/menu",
  "/drops",
  "/store",
  "/settings",
  "/analytics",
  "/transactions",
  "/help",
  "/receipts/",
  // Rule 2: token pages.
  "/r/",
  "/d/",
  "/claim/",
  "/admin-invite/",
  "/partner-invite/",
  "/go/",
  "/reset-password",
  "/oauth/",
  "/s/*/o/",
  "/s/*/account",
];

/** `VERCEL_ENV` → should this deployment be crawled? Unset (local, CI) counts as yes. */
export function crawlableDeployment(vercelEnv: string | undefined): boolean {
  return !vercelEnv || vercelEnv === "production";
}

export function robotsFor(input: { origin: string; crawlable: boolean }): MetadataRoute.Robots {
  if (!input.crawlable) {
    return { rules: [{ userAgent: "*", disallow: "/" }] };
  }
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: [...ROBOTS_DISALLOW] }],
    sitemap: `${input.origin}/sitemap.xml`,
  };
}
