---
description: Secure defaults, secret hygiene, PII boundaries
---

<!-- Generated from .cursor/rules/security-first.mdc by scripts/sync-agent-rules.mjs. Edit the source, then re-run. -->

# Security First — AwaazDo

## Secrets

- NEVER hardcode API keys, DB URLs, or tokens.
- All secrets via `process.env.*`, declared in the zod schema in `lib/env.ts`.
  Only `AUTH_SECRET` and `DATABASE_URL` are required at boot; integration keys
  are optional at boot and asserted lazily with `requireEnv(key)`.
- `.env.local` is gitignored. `.env.local.example` has placeholders only.
- If a secret leaks (in chat, in commit, in screenshot): rotate immediately at provider.

## PII boundaries

- Customer `phone`, `name`, UPI `utr` ref: stay in DB. NEVER sent to:
  - Anthropic (Claude prompts) — only `menu` + `transcript` go
  - STT providers (Sarvam, OpenAI, Groq, Whisper) — only audio bytes + language code
  - LLM logs (`VoiceParseLog`) — only `transcript`, `lang`, model metadata
  - Console / Sentry / OTel — scrub before logging
- Audio bytes: never stored. Streamed to the STT provider and discarded.

## Auth

- Validate authn + authz on every route. No exceptions.
- Reject cross-tenant requests with 404 (not 403) — don't leak existence.
- Webhooks: HMAC signature verification BEFORE any DB read or write.

## Razorpay webhook

Use `verifyRazorpaySignature(rawBody, sig)` from `lib/razorpay.ts`. Its core:

```ts
const expectedHex = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
const sigBuf = Buffer.from(signature, "hex");
const expBuf = Buffer.from(expectedHex, "hex");
if (sigBuf.length !== expBuf.length) return false;
return crypto.timingSafeEqual(sigBuf, expBuf);   // never `sig !== expected`
```

In the route: `if (!verifyRazorpaySignature(rawBody, sig)) return NextResponse.json({}, { status: 401 });`
— read `rawBody` with `req.text()` and verify before `JSON.parse` or any DB access.

## Logging

- New code should use `logger` from `lib/logger.ts` (pino, JSON output, with
  PII redaction paths for phone/email/password/cookie/authorization fields).
- The hot routes (`/api/ai/transcribe`, `/api/ai/parse-order`,
  `/api/transactions`) still log with `console.log(JSON.stringify({...}))` /
  `console.error`. Those lines bypass the redactor, so pass them explicit,
  PII-free fields only — never a request body or a raw error object.
- NEVER log:
  - Request bodies for `/api/auth/*`
  - Anything containing `Authorization`, `Cookie`, `passwordHash`
  - Customer phone/name/UTR
  - Audio bytes / file uploads

## Dependencies

- No `eval`, `Function()`, `dangerouslySetInnerHTML` without explicit review
- `next-auth` is pinned exactly (`5.0.0-beta.32`) — keep it exact; betas break between builds.
- `@anthropic-ai/sdk` is `^0.132.1`. On a 0.x version the caret allows patch
  releases only (`<0.133.0`), so minor bumps are already manual. Bump it
  deliberately, re-run the golden parse-order and parse-drop suites, and keep
  `lib/__tests__/anthropic-request-shape.test.ts` (wire-body fixture) green.
- Run `npm audit` weekly; fix HIGH/CRITICAL before deploy

## DPDP Act readiness

- Data export: Settings → Account → Download my data (`DownloadDataButton`) →
  `GET /api/me/export`, a ZIP: README.txt, account.json, and per store the user
  is an active OWNER of `stores/<slug>/store.json` + one CSV per table. Any
  signed-in user, 5 an hour, not behind `requireActiveBilling`, 413 above
  4.4 MB (Vercel's response cap). Columns are listed per table in
  `lib/data-export.ts`; every other column needs a reason in `notExported`, and
  `lib/__tests__/data-export.test.ts` fails on a new column or store table that
  has neither. Buyers' full names, phones and addresses ARE in orders.csv (the
  written exception in CLAUDE.md); tokens, secrets and private file URLs never.
- Deletion: Settings → Account → Delete account (`DeleteAccountButton`, type the
  store name to confirm) calls `DELETE /api/me`, which deletes the User (cascading
  their `StaffMember` rows). Any vendor where they were the only active OWNER is
  deleted too, with all its data: its platform subscription is cancelled at
  Razorpay first (a failed cancel deletes nothing, 502), and its Blob files
  (`store/`, `menu/`, `payment-proof/` + vendor id) go after the commit. Rules in
  `lib/account-deletion.ts`. Vendors that have another OWNER are kept. There is no
  "retain but scrub contact details" path. A new Blob upload path must start with
  the vendor id under a prefix `storeBlobPrefixes()` lists.
- Grievance contact (DPDP Rules): a role, "Grievance Officer", not a named person
  (decided 2026-12-15), at `GRIEVANCE_EMAIL` (= `SUPPORT_EMAIL`) and the support
  phone, shown by `components/legal/GrievanceContact.tsx` on `/legal/dpdp-rights#grievance-officer`.
  Promised: acknowledge in 72 hours, answer in 30 days (`GRIEVANCE_ACK_HOURS` /
  `GRIEVANCE_ANSWER_DAYS`; the Rules' ceiling is 90). Change the constants, not page text.
- Breach: `docs/runbooks/BREACH_NOTIFICATION.md` (CERT-In within 6 hours, the Data
  Protection Board without delay and in detail within 72, every person affected; no harm
  threshold). A store tells its buyers and we help (decided 2026-12-15). The Privacy Policy's
  `#breach` section promises this: change both together.
- Processors: the Privacy Policy (`#processors`) lists every company that gets personal data,
  with its country (checked 2026-12-17: Vercel functions `iad1`, public photos Blob `iad1`, payment
  screenshots and store-builder Blobs `bom1`, Neon `aws-us-east-1`, Upstash Mumbai, mail on Zoho India;
  Cloudflare Turnstile for `/try` added 2026-12-18, ahead of its keys going live).
  It lists only what production uses: before a new provider, region or key goes live (OpenAI, Groq,
  fal, Sentry and Fly workers are not live), add it with its country, in the same PR.
- Consent (DPDP s. 6, Rules r. 3), decided 2026-12-18: a seller agrees to two things apart, the Terms (with
  18+) and our use of their details, each with its own tick on sign-up and the /try keep form
  (`signUpSchema` `acceptedTerms` + `acceptedPrivacy`) and a partner's sign-in link (`/partner-invite`, partner
  wording), and as two lines under the claim link's button
  (`components/legal/SellerConsent.tsx`, rules in `lib/legal-consent.ts`). Every path that makes an account
  by the seller's own action writes `User.legalAcceptedAt` / `legalVersion` (`legalAcceptance()`,
  `lib/legal-version.ts`; the version is both pages' "Last updated"). An admin-set login records nothing:
  that seller has agreed to nothing yet. Never tie an optional purpose (marketing, quotes, analytics) to
  either tick: it gets its own, unticked. Withdrawal = Delete account (Privacy `#consent`).
- Cookies: only what the service needs (sign-in, cart, device preferences), so there is no cookie banner
  (removed 2026-12-18; it asked about Sentry, which is off and never read the answer). Before Sentry or any
  optional cookie or script goes live, add a real choice that it obeys, off until accepted, in the same PR.
- Children (DPDP s. 9): accounts are 18+, said in the first sign-up tick (`signUpSchema.acceptedTerms`), on the
  claim form and in the Terms; buyers under 18 are covered by the Privacy Policy's `#children` (a parent
  or guardian orders; the store is the Fiduciary). No date of birth, no checkout tick (decided 2026-12-17).
  We run no ads and no cross-site tracking: s. 9(3) bans tracking and targeted ads aimed at children, so
  any ad, pixel or analytics script needs that review, and `#children` changed with it.
- Nominees (DPDP s. 14, Rules r. 14(4)), decided 2026-12-18: a signed-in person names up to 3 people in
  Settings → Account → Nominee (`/settings/nominee`, `PUT /api/me/nominees`, `DataNominee` per `User`; rules in
  `lib/data-nominee.ts`). Data rights only, never the store, its money or a login; we never contact them. A
  nominee's name and contact are PII: never in a log, Sentry or an error body. In Download my data, gone with the
  login. A nominee's request: `docs/runbooks/NOMINEE_REQUEST.md`. The DPDP page's `#board` says a complaint goes
  to the Data Protection Board after our Grievance Officer's answer.
- Buyers: a signed-in buyer deletes their own account on `/s/[slug]/account`
  (`DELETE /api/s/customer/profile`). Orders keep the buyer's details, which are
  the store's records (the store is the Data Fiduciary for them, we are its
  processor: Terms, "Buyers' personal data"); a buyer asks the store to remove them.
  Checkout shows the notice from `lib/buyer-privacy.ts`.
