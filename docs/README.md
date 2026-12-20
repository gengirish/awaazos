# docs/

Index of the operational and planning docs. Code wins wherever a doc disagrees with it.

## Repo root

| File | Purpose |
|---|---|
| [`../CLAUDE.md`](../CLAUDE.md) | Working conventions: commands, deploy topology, the two Redis surfaces, money, tenancy, PII |
| [`../ARCHITECTURE.md`](../ARCHITECTURE.md) | System diagrams, data model, ADRs |
| [`../TODO.md`](../TODO.md) | Open items, each with where the code is and how to verify it |
| [`ICP.md`](ICP.md) | Who we build for (Instagram cloud kitchens), what fits them today, gaps in order |
| [`NAMING.md`](NAMING.md) | Product name and domain: why rename from AwaazOS, the Ordaro recommendation, every candidate checked and why not |
| [`INTERNAL_DEMO_STORES.md`](INTERNAL_DEMO_STORES.md) | Internal API that builds a demo store for a prospect and hands it over (founder outreach) |
| [`STORE_BUILDER_MCP.md`](STORE_BUILDER_MCP.md) | Store builder: a demo store from a chat or an image, over MCP (stdio / HTTP) and the admin chat page; client configs, tools, approval rules |
| [`TRY_STORE.md`](TRY_STORE.md) | Instant demo store: one description → a 7-day demo store, public (behind a flag) and on `/admin/demo-stores/new` |
| [`RAZORPAY_SUBSCRIPTIONS_PLAN.md`](RAZORPAY_SUBSCRIPTIONS_PLAN.md) | The 30-day trial, the lock and Starter subscriptions: design and what shipped per phase |
| [`REFERRALS.md`](REFERRALS.md) | "Refer a seller": store-to-store referrals paid in free months, attribution and redemption |

## Operations

| File | Purpose |
|---|---|
| [`OBSERVABILITY.md`](OBSERVABILITY.md) | Sentry, logs, health checks, `/admin/metrics`, log-drain alerts |
| [`PERFORMANCE.md`](PERFORMANCE.md) | Mobile baseline numbers, what is in the shared JS bundle, the CI bundle-size budget, manual Lighthouse runs |
| [`runbooks/INCIDENT_RESPONSE.md`](runbooks/INCIDENT_RESPONSE.md) | Severity levels, first 10 minutes, triage, mitigations |
| [`runbooks/ON_CALL.md`](runbooks/ON_CALL.md) | Daily checks, alert routing, provider escalation contacts |
| [`runbooks/ROLLBACK.md`](runbooks/ROLLBACK.md) | Rolling back Vercel, the Fly worker app and the Fly Whisper app |
| [`runbooks/BREACH_NOTIFICATION.md`](runbooks/BREACH_NOTIFICATION.md) | Personal data breach: the 6 h CERT-In and 72 h Board clock, containment, who to tell, notice templates |
| [`runbooks/NOMINEE_REQUEST.md`](runbooks/NOMINEE_REQUEST.md) | A nominee writes in for a seller who died or can't act: checks, proof, what we do |
| [`runbooks/DR_RESTORE.md`](runbooks/DR_RESTORE.md) | Restoring Neon from point-in-time and re-pointing the apps |
| [`runbooks/INSTAGRAM_BROWSER_TEST.md`](runbooks/INSTAGRAM_BROWSER_TEST.md) | The storefront inside Instagram, tested by hand on real phones |
| [`runbooks/LIVE_SUBSCRIPTION_CHECK.md`](runbooks/LIVE_SUBSCRIPTION_CHECK.md) | One real subscription and the trial alerts, checked by hand |
| [`BRANCH_PROTECTION.md`](BRANCH_PROTECTION.md) | Required status checks for `main` (whether protection is enabled is TODO 4.3) |
| [`DEMO_GUIDE.md`](DEMO_GUIDE.md) | Live demo walkthrough |
| [`../scripts/README.md`](../scripts/README.md) | STT provider smoke scripts, bundle budget, agent-rule sync, Razorpay plan setup, offer seed data, PWA icons |
| [`../services/whisper-stt/README.md`](../services/whisper-stt/README.md) | Self-hosted Whisper ASR on Fly (`awaazos-whisper-stt`) |
| [`../tests/golden/parse-order/README.md`](../tests/golden/parse-order/README.md) | Golden parse-order harness (Claude regression + provider calibration) |
| [`../tests/golden/stt/README.md`](../tests/golden/stt/README.md) | Golden STT harness (gating a new ASR backend) |
| `../tests/golden/parse-drop/`, `../tests/golden/parse-menu/` | Golden sets for the voice drop and menu builders (`npm run test:golden:drop:validate`, `npm run test:golden:menu:validate`) |

## Plans (nothing applied unless the file says so)

| File | Purpose |
|---|---|
| [`CLEANUP_PLAN.md`](CLEANUP_PLAN.md) | Stale code, references and docs cleanup, with progress notes |
| [`CLERK_MIGRATION_PLAN.md`](CLERK_MIGRATION_PLAN.md) | Proposal to move vendor/staff auth from Auth.js to Clerk |
| [`CASHFREE_CONNECT_PLAN.md`](CASHFREE_CONNECT_PLAN.md) | Proposal: "Connect Cashfree", the seller's own Cashfree account by partner OAuth, on the Razorpay Connect pattern (not built) |
| [`STORE_BUILDER_MCP_OAUTH_PLAN.md`](STORE_BUILDER_MCP_OAUTH_PLAN.md) | Proposal: OAuth on the store-builder MCP server so claude.ai and ChatGPT connectors can connect (not built) |
| [`PWA_OFFLINE_PLAN.md`](PWA_OFFLINE_PLAN.md) | Offline counter sales (built; the plan records the decisions) |
| [`NON_FOOD_SELLERS_PLAN.md`](NON_FOOD_SELLERS_PLAN.md) | Non-food sellers after #106: licence type, courier shipping, food-word leftovers (description, stock and sizes shipped) |

## Archive

[`archive/README.md`](archive/README.md): frozen April 2026 material (kickoff spec, generated course,
demo video script). None of it describes the current product.

## Production controls: where they live

A map of the hardening already in the code, so you can find it rather than re-add it.

| Control | Where |
|---|---|
| Security headers (CSP, HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, COOP) | `next.config.mjs` |
| Rate limits (auth, AI, webhooks, writes), backed by Upstash | `lib/ratelimit.ts` |
| `Idempotency-Key` on `POST /api/transactions` | `lib/idempotency.ts` |
| Password policy and common-password blocklist | `lib/password-strength.ts` |
| Per-provider STT circuit breakers and AI usage caps | `lib/circuit-breaker.ts`, `lib/ai-usage-guard.ts` |
| Upstream fetch timeouts | each provider module in `lib/` (`anthropic`, `sarvam`, `openai-stt`, `groq-stt`, `whisper-stt`, `razorpay`, `whatsapp`, `email`, `push`) |
| Postgres `statement_timeout` on heavy reads | `lib/db-timeout.ts`, used by the transaction list and CSV export |
| BullMQ retries/backoff and graceful worker shutdown | `lib/queues.ts`, `workers/index.ts` |
| Legal pages | `app/legal/{privacy,terms,refund,dpdp-rights}` |
| Seller agreement (two ticks) | `components/legal/SellerConsent.tsx`, `lib/legal-consent.ts` |
| Self-service account deletion (DSR) | `DELETE /api/me` |
| Retention (voice logs 90 days, receipts 7 years) | `lib/retention-server.ts`, daily from the Vercel Cron `GET /api/cron/retention`; by hand via `POST /api/admin/retention/run` |
| CI, Dependabot, pre-commit | `.github/workflows/ci.yml`, `.github/dependabot.yml`, `.husky/` + `lint-staged` |
| Billing lock (no new sales, orders or AI spend after an unpaid trial) | `billingAccess()` in `lib/plan.ts`, `requireActiveBilling` |

## Operational checklist

- Vercel needs `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (rate limits, idempotency,
  `/api/ready`). `REDIS_URL` on Vercel must be a public TCP endpoint, never a Fly `*.internal` host.
  See CLAUDE.md "Deploy topology".
- The Fly worker app needs `REDIS_URL` (TCP `rediss://`) for BullMQ.
- Rotate any secret that was ever pasted into chat, email or a ticket.
- Check `GET /api/ready` by hand before a demo. Don't put it on a poller (see OBSERVABILITY.md §3).
- Platform metrics are on `/admin/metrics` (platform `ADMIN`); see OBSERVABILITY.md §4.
