# robots.txt and sitemap.xml: plan

Status: built 2026-12-01 (branch `feat/robots-sitemap`), stores included in the sitemap (owner's decision).
Differences from the plan below: `siteOrigin()` takes the env object (`siteOrigin(process.env)`) and the old
`appBaseUrl()` logic moved to `configuredAppOrigin()` in `lib/canonical-host.ts`, so robots.txt imports no Prisma;
a store with nothing on sale is left out of the sitemap (its page only says orders open soon); the seller-app
Disallow list also covers `/store`, `/transactions` and `/help`.

**Step 1 changed while building:** both files are excluded from the middleware matcher after all. Auth.js
sets its CSRF and callback cookies on every response it handles (production `/pricing` answers
`Set-Cookie` + `Cache-Control: private, no-store`), and Vercel's CDN never caches a response that sets a
cookie, so a sitemap behind the middleware would reach Neon on every crawl. The price is that an old host
serves its own robots.txt instead of a 308; its `Sitemap:` line names awaazdo.store and its pages still 308,
so Google still ends up with one sitemap. They stay in `isPublicPath()` as well. The E2E checks neither
file sets a cookie.

## The problem, as it is on production today

```
$ curl -sI https://awaazdo.store/robots.txt
HTTP/1.1 307 Temporary Redirect
Location: /sign-in?callbackUrl=https%3A%2F%2Fawaazdo.store%2Frobots.txt
```

`/sitemap.xml` gives the same 307. Google gets no robots.txt and no sitemap, so the public pages we have
shipped (store pages, product links `/s/<slug>/p/<itemId>`, Reel pages `/v/<id>`, `/pricing`, `/contact`,
`/legal/*`) are found only by following links.

There are **two** causes, and fixing only the first gives a 404 instead of a redirect:

1. **The auth middleware catches both paths.** The `middleware.ts` matcher covers them, and
   `isPublicPath()` in `lib/auth.config.ts` doesn't list them, so `authorized()` sends a signed-out
   visitor (every crawler) to `/sign-in`.
2. **Neither file exists.** There is no `app/robots.ts`, `app/sitemap.ts`, `public/robots.txt` or
   `public/sitemap.xml`.

## What ships (one PR, no schema change, no migration)

### Step 1: let crawlers through the middleware

In `lib/auth.config.ts`, add `/robots.txt` and `/sitemap.xml` to the public paths: a small
`PUBLIC_CRAWLER_FILES` set next to `PUBLIC_PWA_FILES`, checked in `isPublicPath()`.

Also exclude them in the `middleware.ts` matcher, like `opengraph-image.png` (see "Step 1 changed while
building" above for why: Auth.js cookies stop the CDN caching the sitemap).

### Step 2: one helper for the site's address

Both files need absolute URLs. Add `siteOrigin()` to `lib/canonical-host.ts`: `https://<CANONICAL_HOST>` when
it is set, else `appBaseUrl()`'s answer (move that function's body here, or have it call this). It reads env
only, never the request's `Host` header (the same rule `appBaseUrl()` follows). On production it answers
`https://awaazdo.store` whatever `AUTH_URL` says.

### Step 3: `app/robots.ts`

A Next metadata route (`MetadataRoute.Robots`). It is static, reads no data and is built once:

```
User-agent: *
Allow: /
Disallow: /api/
Disallow: /admin
Disallow: /home
Disallow: /onboarding
Disallow: /pos
Disallow: /orders
Disallow: /menu
Disallow: /drops
Disallow: /settings
Disallow: /analytics
Disallow: /receipts/
Disallow: /r/
Disallow: /d/
Disallow: /claim/
Disallow: /admin-invite/
Disallow: /reset-password
Disallow: /s/*/o/
Disallow: /s/*/account
Sitemap: https://awaazdo.store/sitemap.xml
```

- Take the seller-app paths from the real route groups under `app/(vendor)` and `app/(onboarding)` when you build
  it; the list above is from memory of the nav. Those pages redirect a crawler to sign-in anyway; the
  Disallow lines stop them from wasting crawl budget.
- `/r/`, `/d/`, `/s/*/o/` are token pages (receipts, rider links, buyer orders). They must never be crawled.
- **Do not** disallow `/c/`, `/survey` or `/s/*/preorder/`. They carry `noindex`, and a crawler that is not
  allowed to fetch a page never sees its `noindex`, so a disallowed page that is linked from elsewhere can still
  be listed. They stay crawlable and drop out on their own.
- On a deployment other than production (`VERCEL_ENV !== "production"`) answer `Disallow: /`. Previews are off
  today, but this keeps any future preview out of Google.

### Step 4: `app/sitemap.xml/route.ts`

Use a route handler, not `app/sitemap.ts`. `sitemap.ts` either prerenders at build, which needs the database
and breaks CI (CI builds with a dummy `DATABASE_URL`), or runs uncached on every crawl. A route handler can be
`force-dynamic` and set its own CDN cache:

- `dynamic = "force-dynamic"`, `runtime = "nodejs"`.
- `Cache-Control: public, s-maxage=21600, stale-while-revalidate=86400`. Each region's CDN copy is
  rebuilt at most every 6 hours, and only when a crawler asks. That is a request, not a timer, so it obeys the
  no-timers rule and lets Neon sleep.
- `Content-Type: application/xml; charset=utf-8`.

Split it the way the repo does elsewhere:

- `lib/sitemap.ts` (pure): `buildSitemapXml(entries)` → string, escaping `& < > " '` in every `<loc>`;
  `staticSitemapEntries(origin, { painReelsOn })`.
- `lib/sitemap-server.ts`: one query for stores, one for their items, both with hand-written `select`
  allowlists (`slug`, `id`, `updatedAt` only).

What it lists:

| URLs | Rule |
| --- | --- |
| `/`, `/pricing`, `/contact`, `/legal/privacy`, `/legal/terms`, `/legal/refund`, `/legal/dpdp-rights` | always |
| `/v/<id>` for every `painReelIds()` | only while `PAIN_REEL_BASE_URL` is set (unset makes every `/v` page 404) |
| `/s/<slug>` | `isActive`, `isDemo: false`, `settings.publishStorefront: true`; `lastmod` = `Vendor.updatedAt` |
| `/s/<slug>/p/<itemId>` | items of those stores matching `STOREFRONT_MENU_ITEM_WHERE`; `lastmod` = `MenuItem.updatedAt` |

Never listed: `/c/*`, `/survey`, `/s/*/preorder/*` (all `noindex`), sign-in, sign-up, forgot-password,
token pages, demo stores (`noindex` in `storefront-view.tsx`).

Use the item id in product URLs, never `MenuItem.slug` (a rename changes the slug; see `storefront.mdc`).
Leave out `changefreq` and `priority`: Google ignores both. Cap the output at 45,000 URLs and log a warning
when a sitemap index is needed (far off today).

If the database query fails, return the static entries with a short cache (`s-maxage=300`) rather than a 500,
so a sleeping or unreachable database never leaves Google with a broken sitemap.

### Step 5: tests

- **Unit** (`lib/__tests__/sitemap.test.ts`): XML escaping; static entries; Reel URLs only when the base is set;
  origin taken from `CANONICAL_HOST`.
- **Unit** (`lib/__tests__/canonical-host.test.ts`): `siteOrigin()` and `configuredAppOrigin()` cases.
- **E2E** (`e2e/public.spec.ts`):
  - `/robots.txt` answers 200 (no redirect), is `text/plain`, contains `Sitemap:` and `Disallow: /r/`.
  - `/sitemap.xml` answers 200 XML and contains `/pricing`.
  - A store created with `createVendorSession()` and published appears in the sitemap with one of its
    items' `/p/` links. An unpublished store does not appear.

### Step 6: docs

- `.cursor/rules/storefront.mdc`, "Landing page" section: two lines saying what robots.txt allows and what the
  sitemap lists, and that a new public page joins `staticSitemapEntries` or stays out on purpose. Then
  `npm run sync:agent-rules`.
- Nothing goes in CLAUDE.md.

## After merge (production checks)

1. `curl -sI https://awaazdo.store/robots.txt` and `/sitemap.xml` → `200`.
2. `curl -s https://awaazos.intelliforge.tech/robots.txt` → 200 with `Sitemap: https://awaazdo.store/sitemap.xml`;
   neither file on awaazdo.store answers `Set-Cookie`, and a second sitemap fetch shows `X-Vercel-Cache: HIT`.
3. Open the sitemap and check that it lists Pravarha (`/s/pravarha-holistic-services`) and none of the demo
   stores.
4. Google Search Console (owner action): add or verify the `awaazdo.store` property, submit
   `https://awaazdo.store/sitemap.xml`, and run URL Inspection on one store page and one `/p/` page.

## Decision for the owner (decided 2026-12-01: stores are included)

**Should published stores go in the sitemap, or only our own pages?** Store pages are already open to search
engines (only demo stores carry `noindex`), so listing them only speeds up discovery. That speed is also
where most of the SEO value is. But a home seller who opted in to "publish my store" agreed to a shareable
link, not necessarily to being in Google. The plan above includes them. The cautious version lists only our own
pages now and adds stores behind a per-store setting later (`VendorSettings.showInSearch`, which needs a
migration).

## Effort

About half a day including tests: roughly 150 lines of code plus specs, one PR, no migration.
