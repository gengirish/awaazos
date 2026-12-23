import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { crawlableDeployment, robotsFor, ROBOTS_DISALLOW } from "../robots";
import {
  buildSitemapXml,
  servedPainReelEntries,
  escapeXml,
  LEGAL_LAST_UPDATED,
  SITEMAP_URL_CAP,
  STATIC_SITEMAP_PATHS,
  staticSitemapEntries,
  storeSitemapEntries,
} from "../sitemap";

const ORIGIN = "https://awaazdo.store";
const d = (iso: string) => new Date(iso);

const BUILT = d("2026-12-02T06:00:00Z");

describe("staticSitemapEntries", () => {
  it("lists our own public pages, then the Reel pages given", () => {
    const paths = staticSitemapEntries([{ path: "/v/a", lastModified: d("2026-11-19T00:00:00+05:30") }], BUILT).map(
      (e) => e.path,
    );
    expect(paths).toEqual([...STATIC_SITEMAP_PATHS, "/v/a"]);
  });

  it("dates every page: a legal page by its Last updated day, the rest by the build", () => {
    const byPath = new Map(staticSitemapEntries([], BUILT).map((e) => [e.path, e.lastModified]));
    expect(byPath.get("/")).toEqual(BUILT);
    expect(byPath.get("/pricing")).toEqual(BUILT);
    expect(byPath.get("/contact")).toEqual(BUILT);
    expect(byPath.get("/legal/privacy")?.toISOString()).toBe("2026-12-17T18:30:00.000Z");
    expect([...byPath.values()].every((v) => v instanceof Date)).toBe(true);
  });

  it.each(Object.entries(LEGAL_LAST_UPDATED))("%s matches the Last updated line the page prints", (route, day) => {
    const file = path.join(process.cwd(), "app", "(marketing)", ...route.split("/").filter(Boolean), "page.tsx");
    const printed = readFileSync(file, "utf8").match(/Last updated: (\d{1,2}) (\w+) (\d{4})/);
    expect(printed, `${file} has no "Last updated:" line`).not.toBeNull();
    const [, dd, month, yyyy] = printed!;
    const mm = String(new Date(`${month} 1, 2000`).getMonth() + 1).padStart(2, "0");
    expect(`${yyyy}-${mm}-${dd.padStart(2, "0")}`).toBe(day);
  });

  it("never lists a noindex or sign-in page", () => {
    for (const path of ["/survey", "/offer", "/try", "/sign-in", "/sign-up", "/forgot-password"]) {
      expect(STATIC_SITEMAP_PATHS).not.toContain(path);
    }
    expect(STATIC_SITEMAP_PATHS.some((p) => p.startsWith("/c/"))).toBe(false);
  });
});

describe("servedPainReelEntries", () => {
  it("is empty while PAIN_REEL_BASE_URL is unset (every /v page 404s then)", () => {
    expect(servedPainReelEntries(undefined)).toEqual([]);
  });

  it("lists every Reel page once the films are published, dated the day it went live", () => {
    const entries = servedPainReelEntries("https://blob.example/pain-reels");
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((e) => /^\/v\/[a-z0-9_-]+$/.test(e.path))).toBe(true);
    expect(entries.every((e) => e.lastModified instanceof Date && !Number.isNaN(e.lastModified.getTime()))).toBe(true);
    expect(entries.find((e) => e.path === "/v/orders_scattered")?.lastModified?.toISOString()).toBe(
      "2026-11-18T18:30:00.000Z",
    );
  });
});

describe("storeSitemapEntries", () => {
  it("lists a store and one product link per item on sale, by item id", () => {
    const entries = storeSitemapEntries([
      {
        slug: "sam-store",
        updatedAt: d("2026-11-01T00:00:00Z"),
        items: [
          { id: "item1", updatedAt: d("2026-11-20T10:00:00Z") },
          { id: "item2", updatedAt: d("2026-11-05T00:00:00Z") },
        ],
      },
    ]);
    expect(entries.map((e) => e.path)).toEqual(["/s/sam-store", "/s/sam-store/p/item1", "/s/sam-store/p/item2"]);
    // The store page shows its items, so its lastmod is the latest of the store and items.
    expect(entries[0].lastModified?.toISOString()).toBe("2026-11-20T10:00:00.000Z");
    expect(entries[2].lastModified?.toISOString()).toBe("2026-11-05T00:00:00.000Z");
  });

  it("keeps the store's own date when it is newer than every item", () => {
    const [store] = storeSitemapEntries([
      { slug: "s", updatedAt: d("2026-12-01T00:00:00Z"), items: [{ id: "i", updatedAt: d("2026-11-01T00:00:00Z") }] },
    ]);
    expect(store.lastModified?.toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });

  it("leaves out a store with nothing on sale", () => {
    expect(storeSitemapEntries([{ slug: "empty", updatedAt: d("2026-11-01T00:00:00Z"), items: [] }])).toEqual([]);
  });
});

describe("buildSitemapXml", () => {
  it("writes absolute URLs with lastmod where known", () => {
    const { xml, count, truncated } = buildSitemapXml(`${ORIGIN}/`, [
      { path: "/" },
      { path: "/s/sam-store", lastModified: d("2026-11-20T10:00:00Z") },
    ]);
    expect(count).toBe(2);
    expect(truncated).toBe(false);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain("<url><loc>https://awaazdo.store/</loc></url>");
    expect(xml).toContain(
      "<url><loc>https://awaazdo.store/s/sam-store</loc><lastmod>2026-11-20T10:00:00.000Z</lastmod></url>",
    );
    expect(xml).not.toContain("changefreq");
    expect(xml).not.toContain("priority");
  });

  it("escapes XML in every loc", () => {
    expect(escapeXml(`a&b<c>"d'`)).toBe("a&amp;b&lt;c&gt;&quot;d&apos;");
    const { xml } = buildSitemapXml(ORIGIN, [{ path: "/x?a=1&b=2" }]);
    expect(xml).toContain("<loc>https://awaazdo.store/x?a=1&amp;b=2</loc>");
  });

  it("is a valid empty urlset with no entries", () => {
    expect(buildSitemapXml(ORIGIN, []).xml).toContain("<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n</urlset>");
  });

  it("stops at the cap and says so", () => {
    const many = Array.from({ length: SITEMAP_URL_CAP + 3 }, (_, i) => ({ path: `/p/${i}` }));
    const { count, truncated } = buildSitemapXml(ORIGIN, many);
    expect(count).toBe(SITEMAP_URL_CAP);
    expect(truncated).toBe(true);
  });
});

describe("robots.txt rules", () => {
  it("allows the site, points at the sitemap and keeps token pages out", () => {
    const robots = robotsFor({ origin: ORIGIN, crawlable: true });
    expect(robots.sitemap).toBe(`${ORIGIN}/sitemap.xml`);
    const [rule] = Array.isArray(robots.rules) ? robots.rules : [robots.rules];
    expect(rule.allow).toBe("/");
    for (const path of ["/api/", "/r/", "/d/", "/s/*/o/", "/s/*/account", "/claim/", "/pos"]) {
      expect(rule.disallow).toContain(path);
    }
  });

  it("never disallows a noindex page or a public one, so Google can see the noindex", () => {
    for (const path of ["/c/", "/survey", "/offer", "/s/", "/v/", "/pricing", "/contact", "/legal"]) {
      expect(ROBOTS_DISALLOW.some((rule) => path.startsWith(rule))).toBe(false);
    }
    expect(ROBOTS_DISALLOW.some((rule) => rule.includes("preorder"))).toBe(false);
  });

  it("disallows everything on a Vercel deployment other than production", () => {
    expect(crawlableDeployment("preview")).toBe(false);
    expect(crawlableDeployment("development")).toBe(false);
    expect(crawlableDeployment("production")).toBe(true);
    expect(crawlableDeployment(undefined)).toBe(true);
    const closed = robotsFor({ origin: ORIGIN, crawlable: false });
    expect(closed.rules).toEqual([{ userAgent: "*", disallow: "/" }]);
    expect(closed.sitemap).toBeUndefined();
  });
});
