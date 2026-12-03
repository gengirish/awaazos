import { siteOrigin } from "@/lib/canonical-host";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  buildSitemapXml,
  servedPainReelEntries,
  staticSitemapEntries,
  storeSitemapEntries,
  type SitemapEntry,
} from "@/lib/sitemap";
import { loadSitemapStores } from "@/lib/sitemap-server";

/**
 * /sitemap.xml (rules in lib/sitemap.ts). A route handler, not app/sitemap.ts: that file would
 * either prerender at build (needs the database; CI builds with a dummy one) or run uncached on
 * every crawl. Here the CDN keeps each copy for 6 hours and rebuilds it only when a crawler asks,
 * a request rather than a timer, so Neon can sleep.
 *
 * If the store query fails, our own pages still go out, cached for 5 minutes only.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const CACHE_OK = "public, max-age=0, s-maxage=21600, stale-while-revalidate=86400";
const CACHE_DEGRADED = "public, max-age=0, s-maxage=300";

/** When this deployment was built (`SITE_BUILT_AT`, inlined by next.config.mjs): lastmod of our own pages. */
function builtAt(): Date {
  const built = new Date(process.env.SITE_BUILT_AT ?? "");
  return Number.isNaN(built.getTime()) ? new Date() : built;
}

export async function GET(): Promise<Response> {
  const origin = siteOrigin(process.env);
  const entries: SitemapEntry[] = staticSitemapEntries(servedPainReelEntries(env.PAIN_REEL_BASE_URL), builtAt());

  let cache = CACHE_OK;
  try {
    entries.push(...storeSitemapEntries(await loadSitemapStores()));
  } catch (err) {
    cache = CACHE_DEGRADED;
    logger.error({ route: "sitemap.xml", error: err instanceof Error ? err.message : "unknown" }, "sitemap stores failed");
  }

  const { xml, count, truncated } = buildSitemapXml(origin, entries);
  if (truncated) {
    logger.warn({ route: "sitemap.xml", listed: count, total: entries.length }, "sitemap needs an index");
  }

  return new Response(xml, {
    status: 200,
    headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": cache },
  });
}
