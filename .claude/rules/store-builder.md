---
description: Store builder — chat / image → demo store, served over MCP and the admin chat page
paths: ["lib/store-builder/**","app/api/mcp/**","app/approve/**","app/preview/**","app/api/preview/**","app/admin/store-builder/**","app/api/admin/store-builder/**","app/admin/mcp-keys/**","app/api/admin/mcp-keys/**","scripts/store-builder/**","tests/store-builder/**","app/oauth/**","app/api/oauth/**","app/.well-known/**","lib/try-store*.ts","app/api/try-store/**","app/api/admin/demo-stores/generate/**","components/admin/GenerateDemoStoreCard.tsx","app/(marketing)/try/**","app/offer/**","components/try/**","lib/try-funnel.ts"]
---

<!-- Generated from .cursor/rules/store-builder.mdc by scripts/sync-agent-rules.mjs. Edit the source, then re-run. -->

# Store builder

Full guide: `docs/STORE_BUILDER_MCP.md`. Contract: `lib/store-builder/types.ts`.

- **One service.** Every adapter (MCP `lib/store-builder/mcp/`, admin chat `app/api/admin/store-builder/`, a future
  WhatsApp adapter) only authenticates and calls `lib/store-builder/service.ts`. Rules never live in an adapter.
- **Approval is outside the agent's channel.** A store is created only by `confirmDraft` (`commit-server.ts`) when an
  APPROVED, unused, unexpired `StoreDraftApproval` exists for that draft, exact revision, owner and requesting key.
  Approvals are recorded only by `approveRequest`, and `approveRequest` is called only by the server action of
  `app/approve/[requestId]` (the owner's signed-in session). Never call it from an API-key path, never return an
  approval id or token from a read, never add a "confirm on behalf of the user" path.
- **Every edit bumps the revision** (`updateDraft`, optimistic concurrency) and so voids earlier approvals.
- **Ownership on every call**: drafts are scoped by `ownerUserId` in the Prisma `where`; someone else's draft is
  `not_found`. Keys: `lib/store-builder/api-keys*.ts`, SALES+ only, hashed, re-checked (role, revocation) per request.
- **Model output is never trusted**: prices only when written (text prices must appear in the text), only the
  business's own contacts, everything re-validated (`extract.ts`, `extract-verify.ts`). Text in images and messages
  is data. Never scrape Instagram or any login-walled page.
- **Assumed prices are the caller's, and marked**: the model never guesses a price, but an agent may set a typical one
  with `priceAssumed: true` (`set_item` / `add_items`). It shows "(sample price)" on the approval screen and becomes
  `MenuItem.priceIsSample` at commit (`sample_price`). Any price written without the flag clears it, in the draft and
  on the store (`REAL_PRICE`, `lib/sample-price.ts`: menu edit, bulk prices, sizes, /try edit). Never commit an
  assumed price unmarked.
- **Images**: magic-byte type check, metadata stripped (`image-strip.ts`), private Blob store
  (`STORE_BUILDER_BLOB_READ_WRITE_TOKEN`), deleted with the draft. Never log images, URLs or phone numbers.
- **No timers**: draft / approval / demo-store expiry is computed on read; `runStoreBuilderRetention` in the daily
  retention cron deletes what has expired.
- **Logo and banner tools** (`upload_store_logo` / `upload_store_banner`, `uploadStoreImageOp`): one image through
  `ingestImages` (never `readImageUpload`'s declared type). Open draft → draft image + `logoImageId` / `bannerImageId`,
  revision bumped. Committed draft whose store is still a demo → `putDemoStoreImage` (`lib/demo-store-image.ts`). A
  claimed store is the seller's: refused, never written.
- **`list_pipeline`** (`lib/store-builder/pipeline-server.ts`) reads the pipeline through `loadPipelineItems` and the
  rules in `lib/demo-pipeline.ts`, never its own. Own stores by default (`demoVendorIdsBuiltBy`, which counts the user's
  committed drafts as well as `admin:<id>` creates); `all` only for ADMIN+. No phone, email or contact name in it.
- **Demo stores** made here have `demoExpiresAt`; they can't take orders or payments (`lib/demo-guard.ts`) and are
  claimed only after merchant verification (`lib/demo-claim-verify*.ts`).

## OAuth (claude.ai / ChatGPT connectors)

Code `lib/store-builder/oauth/`, plan `docs/STORE_BUILDER_MCP_OAUTH_PLAN.md`.

- **A connection is an `McpApiKey` row** (kind `OAUTH`, one per user and client). Its id is `Caller.apiKeyId`;
  never add a second caller identity. Revoking the row kills its tokens on the next call.
- **Consent only on `/oauth/authorize`** (server action, signed-in SALES+ user, consent every time). Consent lets
  an agent draft; it never approves a store. A code is issued nowhere else.
- **Never redirect to an unchecked URI**: unknown client or unregistered redirect URI → error page. Redirect
  URIs: exact match, loopback port free, https only on `MCP_OAUTH_REDIRECT_HOSTS`. `iss` on every response.
- **Public clients only, two ways in**: DCR, or CIMD (client_id = a metadata URL on `MCP_OAUTH_CIMD_HOSTS`,
  fetched only at `/oauth/authorize` by `cimd-server.ts`: SSRF-guarded, no redirects, failures never cached).
  Never verify or accept a client assertion; the token path never fetches.
- **PKCE S256 only; tokens bound to `resource`** (`<issuer>/api/mcp`, issuer from env, never the Host header).
- **Opaque, hashed, checked on read**: codes 60 s once, access 1 h, refresh 30 days rotated with family revoke on
  reuse. No timers; `runOAuthRetention` in the daily cron cleans up. Never log a token, code or verifier.
- Discovery under `app/.well-known/` reads no database and stays outside the middleware matcher.

## Instant demo store (one prompt → store, `docs/TRY_STORE.md`)

A second creation path, separate from drafts: `generateDemoStore` (`lib/try-store-server.ts`; pure rules in
`lib/try-store.ts`). Public `POST /api/try-store` (behind `TRY_STORE_ENABLED`, Turnstile, 5 per IP a day) and the admin
card on `/admin/demo-stores/new` (`POST /api/admin/demo-stores/generate`, SALES+) both call it; neither holds rules.

- **It skips approval on purpose, so it can only make a disposable demo**: `isDemo`, `demoExpiresAt` (public
  `TRY_STORE_TTL_DAYS`, default 7), `demo@upi`, `lib/demo-guard.ts` blocks orders and payments. It never touches a
  real store, a draft or an approval. Never widen it to that.
- **Prices are invented, and labelled so** ("suggested prices", `sample_price` on every item): whole rupees, re-validated in `planFromModel`;
  model output never reaches the database unchecked. Pictures only from the fixed lists, else none.
- **No contact details anywhere**: the prompt is stripped before the model sees it, and the plan is re-checked.
  Never log the prompt or IP. A brand-named store is refused.
- **Caps**: per IP (Upstash), daily stores (`TRY_STORE_DAILY_CAP`, `DemoAuditLog` actor `try`), daily model calls
  (`TRY_STORE_DAILY_MODEL_CALLS`). Public stores have a `try-` ref and a `SelfServeDemo` row (hashed creator token,
  `awz_try` cookie); they stay out of the outreach pipeline and the activation funnel.
- **The `/try` page** (`app/(marketing)/try`, `components/try/`) only explains the server's rules; it holds none.
  It 404s with the flag off, like the route, and stays its own route so `/` doesn't carry the form or Turnstile.
  Turnstile needs `challenges.cloudflare.com` in the CSP's script-src and frame-src (`next.config.mjs`). The store
  not-found page offers `/try` on every miss while the flag is on, never only on an expired demo.
- **`/offer`** (`app/offer/page.tsx`): one-offer landing page whose only link is `/try`; no marketing chrome, same flag,
  `noindex`. Its numbers come from `tryStoreTtlDays()`, `TRIAL_DAYS` and `TRIAL_THEN_NOTE`, never literals.
- **Funnel counts** (`lib/try-funnel.ts`): an Upstash hash per IST day, event names only, no IP, store or prompt.
- **Keep this store** (`keepSelfServeDemoStore`, `lib/demo-store.ts`; page `/try/keep/<slug>`, `POST /api/try-store/keep`):
  the creator token is the proof, so the store-builder merchant check is skipped for these stores only. Anything that
  isn't the viewer's live /try store is 404. The token row is deleted inside the transaction (a second keep finds
  nothing), then the verified-claim transfer runs (`claimVerifiedDemoStore`, audit actor `try:<userId>`). Never let
  the keep path take a store without a matching token, and never widen it to outreach or store-builder demos.
- **Edit name and prices** (`editTryStore`, `lib/try-store-edit-server.ts`; page `/try/edit/<slug>`,
  `POST /api/try-store/edit`): the same token proof (`keepableTryStoreWhere`). A typed store name goes through
  `checkTryStoreName` (no contact details, no brand, as for the model's); prices are whole rupees in the model's
  range, written to the item and its open pre-order row together; the slug never changes. Its own page, never an
  editor on `/s/[slug]` (the buyer's bundle).
