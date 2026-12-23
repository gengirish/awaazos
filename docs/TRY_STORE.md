# Instant demo store (one prompt → store)

PRD: "PRD: AwaazDo Instant Demo Store (v2)", 16/12/2026. This file covers what is built.
Rules for agents: `.cursor/rules/store-builder.mdc`, "Instant demo store".

## Status

| Phase | What | State |
| --- | --- | --- |
| 1. Generator and API | `generateDemoStore`, `POST /api/try-store` (behind a flag), admin card, creator token, limits, Turnstile, content screen | Built |
| 2a. Page | `/try` page, Turnstile widget, progress steps, refusal messages, not-found button, funnel counts | Built |
| 2b. Keep | Creator bar on the demo store, Keep this store (sign up or sign in, then the transfer), Share, Report | Built |
| 2c. Edit | The maker changes the store name and the sample prices before keeping (`/try/edit/<slug>`) | Built |
| 3. Pilot | Flag on, `/try` unlinked, 10 known bakers | Not started |

## How a store is made

```
prompt + category
  → screenPrompt          strip phones, emails, links, UPI ids, handles; too short → too_vague
  → model (forced tool)   one call, retried once only when the plan fails validation
  → planFromModel         every field re-validated; look and timings from the category's fixture
  → createDemoStore       isDemo, demo@upi, demoExpiresAt (public only)
  → applyDemoFixture      items, pictures, one open pre-order, "2+ → free item" offer, slots
  → SelfServeDemo row     public only: SHA-256 of the creator token
```

Code: `lib/try-store.ts` (pure rules, tests in `lib/__tests__/try-store.test.ts`),
`lib/try-store-server.ts` (the one entry point, `generateDemoStore`), `lib/turnstile.ts`.
DB tests: `lib/__tests__/try-store.db.test.ts` (part of `npm run test:drops:db`, throwaway `DATABASE_URL`).

### Model output

The model picks a template within the category (kitchen → bakery or meals, other → wellness or crafts), a name,
tagline, 3–6 items in whole rupees, an add-on and a pre-order. `planFromModel` checks all of it:

- Prices: whole rupees, ₹1–₹1,00,000, stored as paise. They are suggestions, and the UI must say so.
- Names unique across the menu, gift and pre-order. A city is kept only if the prompt contains it.
- The add-on becomes a free gift ("Order any 2 items and get a X free") only if it is cheaper than every item;
  otherwise no gift and no offer.
- Pictures only from the fixed lists (`/food/*.webp`, `/demo/*.svg`); anything else means no picture.
- A brand in the store name, tagline or pre-order title → `refused`. Ingredient brands ("Amul butter") in item
  text are fine.
- The pre-order closes on the weekday the seller wrote (IST), else the fixture default, plus one day for handover.

The prompt is data: it is fenced in the user message and the system prompt says so. Contact details are removed
before the model sees it. The prompt and the caller's IP are never logged; `try_store_generated` logs source,
template, counts, attempts and time only.

## Two entry points

| | Public `POST /api/try-store` | Admin `POST /api/admin/demo-stores/generate` |
| --- | --- | --- |
| Gate | `TRY_STORE_ENABLED=1`, else 404 | SALES+ (`adminRoute`), no flag |
| Abuse | Turnstile, 5 per IP a day, daily store and model-call caps | 30 a day per admin; `assertSalesMayBuild` on a ref |
| Ref | `try-<18 hex>` | the seller ref given, else `gen-<12 hex>`; a taken ref → 409 before any model call |
| Slug | name + random suffix | from the name |
| Expiry | `TRY_STORE_TTL_DAYS` (7) | none (outreach store, same as the manual form) |
| Audit actor | `try` | `admin:<User.id>` |
| Pipeline | hidden from `/admin/demo-stores` and the activation funnel | shown, like any outreach store |

Public responses: 201 `{ data: { slug, url, storeName, expiresAt } }` with the `awz_try` cookie (httpOnly, lax,
up to 5 creator tokens, newest first); 400 `{ error, issues }`; 403 `turnstile_failed`; 422 `too_vague` / `refused`;
429 at the IP limit; 403 `turnstile_failed`; 502 `generation_failed`; 503 `busy` (a daily cap) or `unavailable`
(Turnstile not configured, its secret refused, or unreachable: the route fails closed).
A Turnstile pass (`lib/turnstile.ts`) needs `success`, the action `try_store` and a hostname in `PRODUCTION_HOSTS`; a
secret Cloudflare refuses is `misconfigured` (503, logged as an error), never a bot's 403. So a POST with a junk token
to the live route tests the secret without seeing it: 403 = the secret is good, 503 = it isn't. Each refusal carries a `message` the page can show as is.

## Expiry and deletion

No timers. `demoExpiresAt` is read on every request (`lib/demo-guard.ts` blocks orders and payments on any demo
store). The daily retention cron already deletes expired demo stores that have an external ref, which frees the
slug; `SelfServeDemo` goes with the vendor (cascade).

## The /try page (Phase 2a)

`app/(marketing)/try/page.tsx` (404 while `TRY_STORE_ENABLED` is off, `noindex` until launch) renders
`components/try/TryStoreForm.tsx`: a category (`RadioOption`), one description with three examples per category
(`TRY_EXAMPLES`, `lib/try-store-shared.ts`, each checked against the request schema and the prompt screen in
`lib/__tests__/try-store.test.ts`), the Turnstile widget (`components/try/TurnstileWidget.tsx`, `interaction-only`, a fresh
token after every submit), then POST and a jump to `/s/<slug>`. The progress steps are paced by time (7 s each): the
store is made in one request. `tryErrorMessage` maps every non-201 answer to a sentence.

- No `NEXT_PUBLIC_TURNSTILE_SITE_KEY` → the form says making stores isn't available, and stays disabled. The key is
  inlined at build: redeploy after setting it.
- CSP: `challenges.cloudflare.com` in script-src and frame-src (`next.config.mjs`).
- The store not-found page (`app/s/[slug]/not-found.tsx`) shows "Make your own store in a minute" → `/try` on every
  miss while the flag is on: an expired demo and an unknown slug look the same.
- Funnel counts (`lib/try-funnel.ts`): `try_page_view` (each `/try` render), `offer_page_view` (each `/offer` render) and `generate_started` (a well-formed POST
  inside the IP limit), one Upstash hash per IST day, kept 60 days, no IP or store. `share_tapped` and `claim_started`
  are defined for 2b, `edit_saved` for 2c. No admin page reads them yet (`readTryFunnel`).
- `/offer` (`app/offer/page.tsx`): a one-offer landing page for ads and bio links. Its only link is "Make my demo store"
  → `/try` (twice), with no marketing header or footer; same flag (off → 404), `noindex`, out of the sitemap. The demo's
  days come from `tryStoreTtlDays()`, the trial from `TRIAL_DAYS`, the price line is `TRIAL_THEN_NOTE`. Counted as
  `offer_page_view`.
- Not built: the PRD's fallback to "the category's example store" after a failed generation; the page asks to try again.

## Keep this store (Phase 2b)

**Who is the maker.** `lib/try-store-creator.ts` hashes the tokens in the visitor's `awz_try` cookie (httpOnly, set only
by `POST /api/try-store`) and compares them with `SelfServeDemo.creatorTokenHash`. Nothing else proves it: no
store-builder check (WhatsApp code, Instagram code) for these stores.

**On the store** (`components/try/TryStoreBanner.tsx`, a server component, so `/s/[slug]` gains no JavaScript), for a
store with a `SelfServeDemo` row, in place of the demo line:

- the maker, while the flag is on: "This is your demo store", **Edit name and prices** (`/try/edit/<slug>`, Phase 2c),
  **Keep this store** (`/try/keep/<slug>`), **Share on
  WhatsApp** (`/try/share/<slug>`: counts `share_tapped`, then 302 to `wa.me` with the store link; the slug is only
  shape-checked, no database read);
- anyone else: the demo line, "Made it? Keep it from the phone you made it on" while the flag is on;
- everyone: **Report this store** (mailto `SUPPORT_EMAIL` with the slug in the subject).

The bar sits at the top, not at the bottom as the PRD sketched: the cart bar already holds the bottom on a phone.

**The keep page** (`app/(marketing)/try/keep/[slug]`): 404 unless the viewer made that store and it can still be kept
(`findKeepableTryStore`); opening it counts `claim_started`. Signed in → "Add this store to my account". Signed out →
name, email, password, terms (the sign-up rules), or "Sign in to add this store" (`/sign-in?callbackUrl=/try/keep/<slug>`).
After keeping: the new account is signed in and goes to `/home`, which opens setup (`onboardingDone` is false).

**`POST /api/try-store/keep`**: `{ mode: "new", slug, name, email, password, acceptedTerms: true, acceptedPrivacy: true }` or
`{ mode: "signed_in", slug }`. `authRateLimit` per IP. 200 `{ data: { slug } }` and `awz_vendor`. 400 (issues,
`weak_password` with a reason, `name_required`), 401 `signed_out`, 404 `not_found` (not the maker, expired, kept
already, no cookie), 409 `email_in_use` (sign in instead) or `not_allowed` (the internal demo account), 429. The
log line carries the mode only.

**`keepSelfServeDemoStore`** (`lib/demo-store.ts`): in one transaction, deletes the `SelfServeDemo` row matching the
tokens (count must be 1, so a second keep or a race finds nothing), creates the account when new, then
`claimVerifiedDemoStore`: OWNER, the demo account leaves, `isDemo` off, `demoExpiresAt` cleared, trial = max(existing,
now + 30 days), samples archived, setup restarts, audit `claim` row with actor `try:<userId>`. A new account doesn't
get a sign-up referral or partner credit.

DB tests: `lib/__tests__/try-store.db.test.ts` (keep, someone else's token / no token / expired = 404, taken email,
weak password, the demo account, signed-in keep, the route with and without the cookie).

## Edit name and prices (Phase 2c)

PRD R12. The maker changes the store name and the sample prices before keeping. The same proof as keeping: the
`awz_try` cookie's tokens, hashed, must match the `SelfServeDemo` row of a live demo (`keepableTryStoreWhere`,
`lib/demo-store.ts`). Anything else is 404.

**Its own page, not edits on the store.** The PRD sketched tapping a price on the store itself. That would put a client
editor on `/s/[slug]`, every buyer's page, which has about 3.6 kB of its bundle budget left. So the creator bar and the
keep page link to `/try/edit/<slug>` (`app/(marketing)/try/edit/[slug]`, `components/try/EditTryStoreForm.tsx`):
the store name, then every item buyers can see with its price in whole rupees (pre-order items marked), Save →
back to the store.

**`POST /api/try-store/edit`**: `{ slug, name, prices: [{ id, rupees }] }`. `writeRateLimit` per IP. 200
`{ data: { slug } }`, counts `edit_saved`. 400 (issues, `name_required`, `name_contact`, `name_brand`, `bad_price`,
`unknown_item`), 404 `not_found`, 429. The log line carries the number of prices only.

**`editTryStore`** (`lib/try-store-edit-server.ts`), in one transaction:

- the name goes through `checkTryStoreName` (`lib/try-store.ts`), the model's screen: tidied, at most
  `TRY_STORE_NAME_MAX`, no contact details, no brand. It is published on a public page. `upiName` follows it.
  The slug never changes: the link may already be out on WhatsApp.
- a price is whole rupees, ₹1 to `TRY_MAX_RUPEES` (the model's range), stored as paise on the item and on its row in
  the open pre-order, so the two never disagree. An id that isn't a live item of this store is `unknown_item`.
- one `DemoAuditLog` row, action `try_edit`, actor `try`, no payload (when a reported store changed). Every reader of
  the log filters by action, so it never counts as a store made.
- the rename is written `where: { id, isDemo: true }`: a store kept a moment earlier is not renamed (404).

Item names, descriptions, the tagline and photos are not editable here: once kept, the menu screens do all of it.

DB tests: `lib/__tests__/try-store.db.test.ts` (list, rename + reprice incl. the pre-order row, another maker / no
token / expired / kept = 404, bad name and price, another store's item, the route).

## Phase 2 notes

- Created stores are `DemoAuditLog` `create` rows with actor `try`; kept ones are `claim` rows with actor `try:<userId>`.
  No admin page shows the /try funnel yet (`readTryFunnel`).

## Env

`TRY_STORE_ENABLED`, `TURNSTILE_SECRET_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TRY_STORE_MODEL` (default
`ANTHROPIC_PRIMARY_MODEL`), `TRY_STORE_DAILY_CAP` (200), `TRY_STORE_DAILY_MODEL_CALLS` (400), `TRY_STORE_TTL_DAYS` (7).
All optional at boot (`lib/env.ts`). Turnstile test secret `1x0000000000000000000000000000000AA` always passes (the
action and hostname checks are skipped for Cloudflare's test secrets only).

## Before turning the flag on

- Neon: `prisma migrate deploy` for `20261216000000_self_serve_demo` before the merge.
- Privacy Policy `#processors` lists Cloudflare Turnstile (added 2026-12-18), so its keys may go live.
- Vercel production: `TURNSTILE_SECRET_KEY` and `NEXT_PUBLIC_TURNSTILE_SITE_KEY` (a widget for awaazdo.store) set before
  the build that turns the flag on: the site key is read at build time.
- Gate from the PRD: 20 real prompts through the live model, p95 under 60 s, no contact detail or link in any store.
  Run 2026-12-18 (`claude-haiku-4-5`, `generateDemoStore` on a local database, all four categories, Hinglish, prompts
  carrying a phone, email, `wa.me`, handle and website): first 13/20 made (5 with no pre-order, 2 tiffin/plants read
  as services), p95 13.3 s, no contact or link; after the fix below 20/20, p95 7.9 s, no contact or link.
  Fix: the model may repeat everyday items as the pre-order or leave it out (`"null"`), so `planFromModel` moves the
  repeats, else the first two everyday items, into the pre-order while 3 stay; the prompt says tiffins, meal plans,
  plants and delivered goods are goods.
