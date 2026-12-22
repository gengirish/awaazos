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
 *    Every URL has one: a legal page its "Last updated" day (`LEGAL_LAST_UPDATED`), a Reel page the
 *    day it went live (`PainReel.publishedAt`), our other pages the build time.
 * 5. No `changefreq` / `priority` (Google ignores them). At most `SITEMAP_URL_CAP` URLs; past
 *    that the route needs a sitemap index.
 */
import { istDayIso } from "@/lib/json-ld";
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
  "/compare/counter-billing",
  "/contact",
  "/legal/privacy",
  "/legal/terms",
  "/legal/refund",
  "/legal/dpdp-rights",
];

/**
 * The "Last updated" day each legal page prints (app/(marketing)/legal/<page>/page.tsx), IST.
 * `lib/__tests__/sitemap.test.ts` reads the pages and fails when one changes without this.
 */
export const LEGAL_LAST_UPDATED: Readonly<Record<string, string>> = {
  "/legal/privacy": "2026-12-18",
  "/legal/terms": "2026-12-17",
  "/legal/refund": "2026-11-08",
  "/legal/dpdp-rights": "2026-12-18",
};

/** Below the protocol's 50,000, so a warning comes before Google refuses the file. */
export const SITEMAP_URL_CAP = 45_000;

/** Our own pages (rule 4: a legal page's own date, else `builtAt`), then the Reel pages given. */
export function staticSitemapEntries(painReels: readonly SitemapEntry[], builtAt: Date): SitemapEntry[] {
  const own = STATIC_SITEMAP_PATHS.map((path) => {
    const day = LEGAL_LAST_UPDATED[path];
    return { path, lastModified: day ? new Date(istDayIso(day)) : builtAt };
  });
  return [...own, ...painReels];
}

/** The `/v/<id>` pages that serve today, dated by `publishedAt`: none while `PAIN_REEL_BASE_URL` is unset. */
export function servedPainReelEntries(rawBase: string | undefined): SitemapEntry[] {
  return painReelIds().flatMap((id) => {
    const reel = painReelById(id, rawBase);
    return reel ? [{ path: painReelPath(id), lastModified: new Date(istDayIso(reel.publishedAt)) }] : [];
  });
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
