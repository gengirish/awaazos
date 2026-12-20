import bundleAnalyzer from "@next/bundle-analyzer";
import { withSentryConfig } from "@sentry/nextjs";

// `ANALYZE=true npm run build` writes treemaps to .next/analyze/ (docs/PERFORMANCE.md).
const withBundleAnalyzer = bundleAnalyzer({ enabled: process.env.ANALYZE === "true", openAnalyzer: false });

/** @type {import('next').NextConfig} */

// Strict-but-pragmatic CSP. 'unsafe-inline' and 'unsafe-eval' on script-src
// are tolerated for Next.js 14 inline JSON hydration; nonce-based CSP is a
// future hardening (tracked in TODO.md §4.6). Style 'unsafe-inline'
// is required by Tailwind. Connect-src allowlists every upstream we call.
const CSP = [
  "default-src 'self'",
  // Cloudflare Turnstile on /try (components/try/TurnstileWidget.tsx): its script and its iframe.
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://checkout.razorpay.com https://sdk.cashfree.com https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://*.razorpay.com https://*.cashfree.com https://*.public.blob.vercel-storage.com",
  "font-src 'self' data:",
  // Help page films (lib/help-videos.ts) live in the public Blob store.
  "media-src 'self' https://*.public.blob.vercel-storage.com",
  // Push service worker (/sw.js) and the web app manifest — same origin only.
  "worker-src 'self'",
  "manifest-src 'self'",
  "connect-src 'self' https://api.anthropic.com https://api.sarvam.ai https://api.razorpay.com https://*.razorpay.com https://*.cashfree.com https://api.gupshup.io https://*.sentry.io",
  "frame-src https://api.razorpay.com https://*.razorpay.com https://*.cashfree.com https://challenges.cloudflare.com",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://api.razorpay.com https://*.cashfree.com",
  "upgrade-insecure-requests",
].join("; ");

const SECURITY_HEADERS = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // We DO need microphone for the POS — explicitly allow self only.
  // browsing-topics is FLoC-style tracking; explicitly disabled.
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(self), geolocation=(), payment=(self), browsing-topics=(), interest-cohort=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
  { key: "Content-Security-Policy", value: CSP },
];

const nextConfig = {
  reactStrictMode: true,
  // Inlined at build: sitemap.xml's lastmod for our own pages (app/sitemap.xml/route.ts).
  env: { SITE_BUILT_AT: new Date().toISOString() },
  poweredByHeader: false,
  images: {
    remotePatterns: [
      {
        // Vercel Blob store for menu item photos (POST /api/menu/[id]/image).
        protocol: "https",
        hostname: "*.public.blob.vercel-storage.com",
        pathname: "/**",
      },
    ],
  },
  // Nudge copy the admin edits as text (lib/seller-heartbeat-server.ts reads it with fs).
  outputFileTracingIncludes: {
    "/admin/metrics": ["./content/admin-nudges/*.txt"],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: SECURITY_HEADERS,
      },
      {
        // Buyer order page opens Razorpay Checkout, whose netbanking / 3-D Secure
        // steps run in a cross-origin popup that must post back to its opener.
        // "same-origin" severs that link; "same-origin-allow-popups" keeps
        // isolation for everything else. Later entries override earlier ones.
        source: "/s/:slug/o/:token",
        headers: [{ key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" }],
      },
      {
        // Push service worker: always revalidate so a fix ships on the next
        // page load (browsers also cap SW caching at 24 h, but be explicit).
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
        ],
      },
    ];
  },
};

export default withSentryConfig(withBundleAnalyzer(nextConfig), {
  // Enabled only when SENTRY_AUTH_TOKEN is set in CI/deploy environment.
  // Local builds without token keep working.
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: true,
  widenClientFileUpload: true,
  hideSourceMaps: true,
  disableLogger: true,
  bundleSizeOptimizations: {
    // Session Replay starts its compression worker from a blob: URL, which the
    // CSP above (worker-src 'self') refuses, so the worker never ran and replays
    // already upload uncompressed. Leaving the worker's source out of the replay
    // chunk changes nothing except its size (and one CSP console error).
    excludeReplayWorker: true,
  },
});
