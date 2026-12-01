import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * A `loading.tsx` wraps every page below it in a Suspense boundary, so the page
 * is streamed: the 200 status goes out with the skeleton, and a `notFound()`
 * (or `redirect()`) thrown later can only swap the content, never the status.
 * A missing or another store's drop then answered 200 with "This page could
 * not be found." So no page that calls `notFound()` may sit under one; give
 * each section its own boundary instead (see `app/(vendor)/drops/(list)`).
 */

const APP = path.join(process.cwd(), "app");

function pagesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return pagesUnder(full);
    return /^page\.(tsx|ts|jsx|js)$/.test(entry.name) ? [full] : [];
  });
}

function loadingAncestors(page: string): string[] {
  const found: string[] = [];
  for (let dir = path.dirname(page); dir.startsWith(APP); dir = path.dirname(dir)) {
    for (const ext of ["tsx", "ts", "jsx", "js"]) {
      const file = path.join(dir, `loading.${ext}`);
      if (existsSync(file)) found.push(path.relative(process.cwd(), file));
    }
    if (dir === APP) break;
  }
  return found;
}

describe("pages that call notFound()", () => {
  const pages = pagesUnder(APP).filter((p) => /\bnotFound\(\)/.test(readFileSync(p, "utf8")));

  it("exist (the scan is looking in the right place)", () => {
    expect(pages.some((p) => p.includes(path.join("drops", "[id]", "money")))).toBe(true);
  });

  it.each(pages.map((p) => [path.relative(process.cwd(), p)]))("%s has no loading.tsx above it", (rel) => {
    expect(loadingAncestors(path.join(process.cwd(), rel))).toEqual([]);
  });
});
