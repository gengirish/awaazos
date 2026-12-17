# Instant demo store (one prompt → store)

PRD: "PRD: AwaazDo Instant Demo Store (v2)", 16/12/2026. This file covers what is built.
Rules for agents: `.cursor/rules/store-builder.mdc`, "Instant demo store".

## Status

| Phase | What | State |
| --- | --- | --- |
| 1. Generator and API | `generateDemoStore`, `POST /api/try-store` (behind a flag), admin card, creator token, limits, Turnstile, content screen | Built |
| 2. Frontend and claim | `/try` page, progress steps, Demo banner copy, inline edit, Keep this store, not-found button | Not started |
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
429 at the IP limit; 502 `generation_failed`; 503 `busy` (a daily cap) or `unavailable` (Turnstile not configured or
unreachable: the route fails closed). Each refusal carries a `message` the page can show as is.

## Expiry and deletion

No timers. `demoExpiresAt` is read on every request (`lib/demo-guard.ts` blocks orders and payments on any demo
store). The daily retention cron already deletes expired demo stores that have an external ref, which frees the
slug; `SelfServeDemo` goes with the vendor (cascade).

## Phase 2 notes

- **Keep this store:** match a creator token from `awz_try` against `SelfServeDemo.creatorTokenHash`, then
  `transferDemoStore`. A token for someone else's store answers 404. The store-builder merchant verification
  (`lib/demo-claim-verify*.ts`) is skipped for these stores only.
- Funnel counters (`try_page_view`, `generate_started`, `share_tapped`, `claim_started`) are not built; created
  stores are counted from `DemoAuditLog` rows with actor `try`.
- Turnstile widget: `NEXT_PUBLIC_TURNSTILE_SITE_KEY`. `/try` is its own route so the `/` bundle does not grow.

## Env

`TRY_STORE_ENABLED`, `TURNSTILE_SECRET_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TRY_STORE_MODEL` (default
`ANTHROPIC_PRIMARY_MODEL`), `TRY_STORE_DAILY_CAP` (200), `TRY_STORE_DAILY_MODEL_CALLS` (400), `TRY_STORE_TTL_DAYS` (7).
All optional at boot (`lib/env.ts`). Turnstile test secret `1x0000000000000000000000000000000AA` always passes.

## Before turning the flag on

- Neon: `prisma migrate deploy` for `20261216000000_self_serve_demo` before the merge.
- Gate from the PRD: 20 real prompts through the live model, p95 under 60 s, no contact detail or link in any store.
