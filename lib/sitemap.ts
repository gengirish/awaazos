/**
 * sitemap.xml (docs/SEO_ROBOTS_SITEMAP_PLAN.md). Pure: the route loads the rows
 * (`lib/sitemap-server.ts`) and this file turns them into XML.
 *
 * Rules:
 * 1. Listed: our own public pages (`STATIC_SITEMAP_PATHS`), the Reel pages `/v/<id>` while they
 *    serve (`PAIN_REEL_BASE_URL` set), and every listable store (`isActive`, not a demo,
 *    `publishStorefront`) that has at least one item on sale, with one `/s/<slug>/p/<itemId>` per
 *    item on sale. A store with nothing on sale shows "orders open soon": thin, left out.
 * 2. Never listed: `noindex` pages (`/c/`, `/survey`, `/s/<slug>/preorder/`, demo stores), sign-in
 *    and sign-up, token pages. A new public page joins `STATIC_SITEMAP_PATHS` or stays out on purpose.
 * 3. Product URLs use the item id, never `MenuItem.slug` (a rename changes the slug).
 * 4. A store's `lastmod` is the latest of the store row and its items on sale: the page shows both.
 * 5. No `changefreq` / `priority` (Google ignores them). At most `SITEMAP_URL_CAP` URLs; past
 *    that the route needs a sitemap index.
 */
import { painReelById, painReelIds, painReelPath } from "@/lib/pain-reels";

export type SitemapEntry = { path: string; lastModified?: Date };

export type SitemapStore = {
  slug: string;
  updatedAt: Date;
  items: { id: string; updatedAt: Date }[];
};

/** Our own public pages, in the order they appear. */
export const STATIC_SITEMAP_PATHS: readonly string[] = [
  "/",
  "/pricing",
  "/contact",
  "/legal/privacy",
  "/legal/terms",
  "/legal/refund",
  "/legal/dpdp-rights",
];

/** Below the protocol's 50,000, so a warning comes before Google refuses the file. */
export const SITEMAP_URL_CAP = 45_000;

export function staticSitemapEntries(painReelPaths: readonly string[]): SitemapEntry[] {
  return [...STATIC_SITEMAP_PATHS, ...painReelPaths].map((path) => ({ path }));
}

/** The `/v/<id>` paths that serve today: none while `PAIN_REEL_BASE_URL` is unset. */
export function servedPainReelPaths(rawBase: string | undefined): string[] {
  return painReelIds()
    .filter((id) => painReelById(id, rawBase) !== null)
    .map(painReelPath);
}

function latest(a: Date, b: Date): Date {
  return b.getTime() > a.getTime() ? b : a;
}

/** Rules 1, 3 and 4. */
export function storeSitemapEntries(stores: readonly SitemapStore[]): SitemapEntry[] {
  const out: SitemapEntry[] = [];
  for (const store of stores) {
    if (store.items.length === 0) continue;
    const slug = encodeURIComponent(store.slug);
    const storeModified = store.items.reduce((acc, item) => latest(acc, item.updatedAt), store.updatedAt);
    out.push({ path: `/s/${slug}`, lastModified: storeModified });
    for (const item of store.items) {
      out.push({ path: `/s/${slug}/p/${encodeURIComponent(item.id)}`, lastModified: item.updatedAt });
    }
  }
  return out;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Entries past `SITEMAP_URL_CAP` are dropped; `truncated` says so. */
export function buildSitemapXml(
  origin: string,
  entries: readonly SitemapEntry[],
): { xml: string; count: number; truncated: boolean } {
  const base = origin.replace(/\/+$/, "");
  const kept = entries.slice(0, SITEMAP_URL_CAP);
  const urls = kept.map((e) => {
    const loc = `<loc>${escapeXml(`${base}${e.path}`)}</loc>`;
    const lastmod = e.lastModified ? `<lastmod>${e.lastModified.toISOString()}</lastmod>` : "";
    return `<url>${loc}${lastmod}</url>`;
  });
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    urls.join("\n") +
    (urls.length ? "\n" : "") +
    `</urlset>\n`;
  return { xml, count: kept.length, truncated: entries.length > kept.length };
}
