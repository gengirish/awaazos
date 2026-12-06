import NextAuth from "next-auth";

import { authConfig } from "@/lib/auth.config";

export const { auth: middleware } = NextAuth(authConfig);

export const config = {
  matcher: [
    // Exclude:
    //  - _next static + image optimisation
    //  - favicon
    //  - webhook callbacks (signature-verified, must accept anonymous POST)
    //  - liveness / readiness probes (must be open for uptime monitors)
    //  - health-check sub-paths (/api/health and /api/ready)
    //  - PWA files: the service worker, its offline page, web app manifest and icons
    //    (browsers fetch these without a session; a redirect breaks install/push)
    //  - opengraph-image.png: the site's link-preview card (crawlers have no session)
    //  - robots.txt, sitemap.xml: read by search engines with no session. Auth.js sets cookies on
    //    every response it handles, and Vercel's CDN never caches a response that sets one, so the
    //    sitemap would reach Neon on every crawl. An old host serves them too (no 308); their
    //    Sitemap line names the canonical host.
    //  - food/: the dish drawings public store pages show (lib/food-images.ts)
    //  - demo/: product drawings for fixture demo stores (lib/demo-fixture.ts)
    //  - .well-known/: OAuth discovery for the store-builder MCP server (lib/store-builder/oauth/metadata.ts);
    //    read by claude.ai / ChatGPT with no session, and cookie-free so the CDN caches them
    "/((?!_next/static|_next/image|favicon.ico|api/webhooks|api/health|api/ready|sw.js|offline.html|manifest.webmanifest|icon-192.png|icon-512.png|apple-touch-icon.png|badge-72.png|opengraph-image.png|robots.txt|sitemap.xml|food/|demo/|.well-known/).*)",
  ],
};
