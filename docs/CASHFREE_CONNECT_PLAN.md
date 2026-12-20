# Cashfree Connect ("Connect Cashfree") — plan

Status (20/12/2026): Step 2 built on branch `feat/cashfree-connect`, untested against Cashfree
itself (no sandbox credentials yet). It is inert until the `CASHFREE_*` env vars are set: no card,
button or route does anything without them. Step 1 (the partner dashboard) is still open: the
Cashfree partner signup started 21/10/2026 (`RAZORPAY_PARTNER_PLAN.md`, "Related") and whether it
gave us credentials is unknown. See "As built" at the end for where the code differs from this plan
and what the sandbox must confirm.

Builds on the Razorpay Connect work (`docs/RAZORPAY_PARTNER_PLAN.md`, `lib/razorpay-oauth.ts`,
`lib/storefront-razorpay.ts`). Read that plan first. This one lists only what is different.

## Why

Some sellers already take payments through Cashfree, and some can't get through Razorpay's KYC.
For them, "Pay online" today means opening a second gateway account. With **Connect Cashfree** a
seller links the Cashfree account they already have, the same one-tap way Connect Razorpay works.
Money settles into the seller's own Cashfree account. AwaazDo stays out of the flow of funds, so
it is not a payment aggregator.

**Never** use Cashfree's sub-merchant APIs (`POST /partners/merchants`, "Create Merchant") or its
Easy Split / marketplace settlement for this. Only the OAuth **link an existing account** flow.

Build this only once real sellers ask for Cashfree. Razorpay already covers UPI, card and
netbanking, so a second gateway adds reach, not payment methods.

## What Cashfree's docs say (checked 20/12/2026)

Source: cashfree.com/docs/partners/embedded/oauth-flow. Rows marked **check** are from memory of
Cashfree's PG API or were not on that page. Confirm each against the live docs or sandbox before
coding against it.

| Item | Answer |
| --- | --- |
| Partner credentials | Partner API key (Partner Dashboard → Developers) plus OAuth client id and secret, issued after partner registration through Cashfree support |
| Auth link | `POST {partners}/oauth/auth_link`, headers `x-partner-apikey` and `oauth-client-id`. Body: `response_type: "code"`, `scope: "read_write"`, `state` (8–64 chars), optional `merchant_id`. Returns `auth_link`, valid **1 hour**. We redirect to it (unlike Razorpay, the URL comes from an API call, not a fixed template) |
| Redirect back | to our redirect URL with `merchant_id`, `code` (valid **5 minutes**), `state` and `scope` |
| Token | `POST {partners}/oauth/token`, same two headers, `{ grant_type: "authorization_code", code }` |
| Token response | `access_token` (Bearer, `expires_in: 86400` = **24 h**), `refresh_token` (**90 days**), `merchant_id`, `connection_status: "Linked"` |
| Refresh | same endpoint, `grant_type: "refresh_token"`. **Refresh tokens rotate**: the old one dies at once. The Razorpay lock-and-reread rule applies as is |
| Revoke | `POST {partners}/oauth/{merchant_id}/revoke`. The seller can also unlink from Cashfree's Merchant Dashboard |
| Status | `GET {partners}/merchants/{merchant_id}` (`x-api-version: 2023-01-01`): `CREATED` (onboarding not finished) or `ACTIVE` |
| Create order | `POST {pg}/orders`, `Authorization: Bearer <access_token>`, `x-api-version: 2023-08-01`. Returns `cf_order_id` and `payment_session_id` |
| Order body | **check**: `order_id` (ours), `order_amount` in **decimal rupees**, `order_currency: "INR"`, `customer_details.customer_id` and `customer_phone` (**required**), `order_meta.return_url` |
| Checkout | Cashfree JS SDK, `checkout({ paymentSessionId })`. **check**: script URL, and modal vs redirect mode |
| Read an order | **check**: `GET {pg}/orders/{order_id}` → `order_status` `ACTIVE` / `PAID` / `EXPIRED`, and `order_amount` |
| Refund | **check**: `POST {pg}/orders/{order_id}/refunds` with **our** `refund_id` and `refund_amount` (decimal rupees). Because we choose the refund id, a repeat can be recognised, which is simpler than Razorpay's `receipt` rule |
| Webhooks | Partner Dashboard → Developers → Webhooks: `payment.success`, `payment.failed`, `merchant.unlinked`. "Verify webhook signatures using your partner API key", with **no scheme given**. **check**: Cashfree PG signs with `x-webhook-signature` = base64(HMAC-SHA256(`x-webhook-timestamp` + raw body)). Confirm the header names, the key, and where `merchant_id` sits in the body |
| Hosts | Sandbox: `api-sandbox.cashfree.com/partners` and `sandbox.cashfree.com/pg`. Production: `api.cashfree.com/partners` and `api.cashfree.com/pg` |

### Open questions for Cashfree (ask before building)

1. **Sign-up inside the flow:** can a seller with no Cashfree account sign up and finish KYC
   inside the auth link (like Razorpay's co-branded onboarding)? If not, Settings needs a
   "No Cashfree account?" referral link, and we must find out whether one exists for platform
   partners.
2. **Unregistered sellers:** can a home seller with PAN only (no GST, no registered business)
   reach `ACTIVE`? Most of our ICP are such sellers (`docs/ICP.md`). If not, Cashfree is for the
   minority only, and the Settings copy must say so.
3. **Settlement:** confirm in writing that a linked merchant's payments settle to that merchant
   and never to the partner.
4. **Webhook signature:** scheme, key, and whether one partner-level webhook gets
   `payment.success` for every linked merchant with `merchant_id` in the body.
5. **Commission:** what the partner programme pays on linked volume. This changes nothing in the
   money path.

## Decision needed before Step 2: how orders record the gateway

Razorpay is written into the order model: `Transaction.razorpayOrderId` / `razorpayPaymentId` /
`razorpayRefundId` (read in 13–16 files), and `isOnlinePaymentEnabled` is read in 17.

- **A. Cashfree columns next to Razorpay's (recommended).** `Transaction.cashfreeOrderId`,
  `cashfreePaymentId` and `cashfreeRefundId`, plus Cashfree columns on `VendorSettings`. Only
  additive migrations. No live column is renamed and existing code keeps working. The shared rules
  move behind one small facade (`lib/online-payment.ts`), so call sites ask "which gateway, and
  is it on?" instead of reading Razorpay fields. A third gateway would add a third set of columns.
- **B. Gateway-neutral columns.** Rename to `paymentProvider`, `providerOrderId`, and so on, and
  backfill from Razorpay. Cleaner for gateway three and beyond, but it is a rename on live tables
  plus a 24-file refactor of the paid-marking and refund paths in the same PR. That is the riskiest
  code we have.

Plan A keeps the risk in new code. Take B only when a third gateway is real. The rest of this plan
assumes A.

## Step 1 — Cashfree partner dashboard (user, with Claude in Chrome)

- [ ] Find out whether the 21/10/2026 partner signup finished. If not, register as a
      **Technology / Platform partner** (not aggregator) through Cashfree support.
- [ ] Ask the open questions above and record the answers here.
- [ ] Sandbox first: get the partner API key and the OAuth client id and secret.
- [ ] Redirect URL: `https://awaazdo.store/api/vendor/payments/cashfree/callback`, plus the
      legacy host if it is still canonical when we build (`docs/DOMAIN_MOVE_PLAN.md`), plus
      localhost if allowed.
- [ ] Partner webhook: `https://<canonical host>/api/webhooks/cashfree-partner` with
      `payment.success`, `payment.failed` and `merchant.unlinked`. Record the exact event names the
      form offers and how it signs them.
- [ ] Onboarding branding (logo and name from `lib/brand.ts`), if Cashfree offers it.
- [ ] User sets on Vercel (never pasted in chat): `CASHFREE_PARTNER_API_KEY`,
      `CASHFREE_OAUTH_CLIENT_ID`, `CASHFREE_OAUTH_CLIENT_SECRET`,
      `CASHFREE_PARTNER_WEBHOOK_SECRET` (if it is separate from the API key) and
      `CASHFREE_MODE` (`sandbox` until rollout step 2, then `production`).

## Step 2 — build (Claude Code, own worktree)

One PR, behind the env gate, so it can merge before any seller sees it.

1. **Env** (`lib/env.ts`): the keys above, feature-gated, read lazily with `requireEnv`. The
   Connect Cashfree button shows only when the API key, client id, client secret and
   `PAYMENT_KEYS_ENCRYPTION_KEY` are all set.

2. **Schema** (committed migration under `prisma/migrations/`; **the user runs
   `prisma migrate deploy` on Neon before the merge**):
   - `VendorSettings`: `cashfreeMerchantId` (indexed, not unique, like `razorpayAccountId`),
     `cashfreeAccessTokenEnc`, `cashfreeRefreshTokenEnc`, `cashfreeTokenExpiresAt`,
     `cashfreeRefreshExpiresAt`. Tokens are encrypted with `lib/secret-box.ts`, AAD per vendor and
     column, like Razorpay's.
   - `Transaction`: `cashfreeOrderId` (indexed), `cashfreePaymentId`, `cashfreeRefundId`.
   - `lib/data-export.ts`: export `cashfreeMerchantId`, `cashfreeOrderId`, `cashfreePaymentId` and
     `cashfreeRefundId`. Give the token columns a `notExported` reason. `data-export.test.ts` fails
     until this is done.

3. **One gateway per store.** A store takes online payment through Razorpay **or** Cashfree,
   never both. Connecting Cashfree revokes and clears Razorpay (keys or OAuth), and the reverse
   too. Settings asks first: "This replaces Razorpay for online payments". UPI stays as it is.
   - `lib/online-payment.ts`: `onlineGateway(settings): "razorpay" | "cashfree" | null`.
     `isOnlinePaymentEnabled` and `vendorTakesOnlinePayment` become true for either gateway.
     `ONLINE_PAYMENT_VENDOR_SELECT` gains the Cashfree columns. The 17 readers keep their
     signature, and only the few that open checkout or refund branch on the gateway.

4. **Connect flow**, OWNER + STARTER (same gate as Razorpay Connect):
   - `GET /api/vendor/payments/cashfree/connect`: signed `state` (reuse the Razorpay
     state helpers and move them to a shared `lib/oauth-state.ts`, with a separate cookie name
     `awz_cf_oauth`) → `POST /oauth/auth_link` → 302 to `auth_link`. The return-to-onboarding
     cookie works as in `lib/razorpay-connect.ts`.
   - `GET /api/vendor/payments/cashfree/callback`: state matches the cookie and is fresh → the
     session user is still OWNER of **that** vendor (else 404) → exchange the code at once (it
     lives 5 minutes) → store the encrypted tokens and `merchant_id` → `GET /merchants/{id}`: if not
     `ACTIVE`, save anyway and show "Finish activating your Cashfree account" →
     302 `/settings/payments?connected=cashfree`. Every failure redirects with an error code. No
     JSON bodies, no token in logs.
   - `DELETE /api/vendor/payments` (existing route): in Cashfree mode, call revoke (best effort),
     then clear the columns.
   - Demo stores: 403 `demo_store` before any write or Cashfree call, as with Razorpay.

5. **Token refresh on demand only** (`lib/cashfree-oauth.ts`). This differs from Razorpay: the
   access token lives **24 h**, not 90 days, so most buyer payments hit a refresh. When a buyer
   taps "Pay online", or a seller cancels a paid order, and the access token expires within
   **1 hour** (or a call 401s), refresh inside `SELECT … FOR UPDATE` on the VendorSettings row and
   re-read after the lock, so two concurrent refreshes don't lock the seller out. A store with no
   online order or refund for 90 days loses the refresh token. That is accepted: online pay is
   hidden, and Settings and the setup checklist show "Reconnect Cashfree". **No timer, no cron**
   (cross-cutting rule).

6. **Create the order** (`POST /api/s/[slug]/orders/[token]/cashfree`, beside the Razorpay route).
   Same rate limit, demo guard and storefront rules (`publishStorefront`, lookup by `orderToken`
   with the slug's `vendorId`).
   - `order_id`: ours, random and unique per attempt (`awz_` + cuid). Never the bill number or the
     transaction id. Kept in `cashfreeOrderId`.
   - **Amount:** `order_amount: paiseToRupees(totalPaise)` (`lib/currency.ts`). Read back with
     `rupeesToPaise(order_amount)`, which throws on sub-paise amounts. No `toFixed`, no
     `parseFloat`, no new exception to the money rule. Minimum ₹1.
   - **Buyer details:** Cashfree requires `customer_phone` on the server call (Razorpay only gets a
     client-side prefill). Send the order's phone and an opaque `customer_id` (the transaction id
     hash, never the phone), nothing else. Cashfree is the store's processor here. It must be on the
     Privacy Policy before going live (step 10). Never log the request body.
   - Refusals map as in `lib/razorpay-issue.ts`: 401 → reconnect, 4xx naming KYC or an inactive
     account → "finish activating". The buyer gets `online_payment_unavailable` (pay by UPI), and
     Settings shows the issue until a reconnect or disconnect clears it. Write this as
     `lib/cashfree-issue.ts`, or generalise `razorpay-issue.ts` to take a gateway.

7. **Verify** (`POST …/cashfree/verify`): the browser's "done" is only a hint. Fetch the order as
   the vendor and mark it paid only if `order_status === "PAID"`, `rupeesToPaise(order_amount)`
   equals the order's `totalPaise`, and `order_id` is the `cashfreeOrderId` on file. This is the
   OAuth-mode Razorpay rule, applied to every Cashfree payment.

8. **Paid-marking stays in one place.** Generalise `applyRazorpayCapture`
   (`lib/storefront-payment-issue.ts`) into `applyOnlineCapture({ gateway, vendorId,
   transactionId, orderId, paymentId })`, with Razorpay calling it unchanged. The same drop row
   lock, the same "payment landed on a cancelled order" flag (`lib/payment-issue.ts`), DailySummary
   credited once, and `alertSellerOnlinePaid` after commit. The three Drop invariants stay in
   `lib/drops.ts`.

9. **Webhook** `app/api/webhooks/cashfree-partner/route.ts`: `req.text()` → verify the signature
   with a timing-safe compare **before any DB read or JSON.parse** → `payment.success`: find the
   vendor by `merchant_id` **and** the order by `cashfreeOrderId` within that vendor → fetch the
   order from Cashfree as that vendor (don't trust the body's amount) → `applyOnlineCapture`.
   `merchant.unlinked`: clear that merchant's tokens. Return 200 for handled, irrelevant or
   unmatched events and 500 only for our own failures (same rules as
   `lib/storefront-razorpay-webhook.ts`). The `middleware.ts` matcher already skips
   `api/webhooks`. Never log the body.

10. **Refunds** (`lib/storefront-order-refund.ts`): branch on the gateway. MANAGER and up, refund
    first, outside the DB transaction, then `cancelOrder` records `cashfreeRefundId`. Our
    `refund_id` is `awz_rf_` + transaction id, so a retry after a timeout or 5xx re-posts the
    **same** id, and Cashfree either returns the existing refund or refuses the duplicate. Never
    two refunds. Read the order's refunds first anyway, as the Razorpay path does. The "Refund from
    Cashfree" wording replaces "Refund from Razorpay" when a refund failed.

11. **Checkout UI** (`components/storefront/CashfreePayButton.tsx`, the twin of
    `RazorpayPayButton.tsx`): load the Cashfree SDK only on tap, pass `paymentSessionId`. The
    Razorpay order-page rules apply unchanged (`lib/storefront-direct-pay.ts`, `OnlinePayFlow`):
    "Pay online" only, UPI hidden until Cashfree fails or the window closes, never on
    "processing", and `?pay=1` opens it once. Check the CSP (`script-src`, `frame-src`,
    `connect-src`) for Cashfree's domains and the bundle budget (`npm run perf:budget`): the SDK
    must not enter the shared bundle.

12. **Settings** (`/settings/payments`): "Online payments" offers **Connect Razorpay** and
    **Connect Cashfree**. The connected state shows the merchant id, sandbox/live, and "Finish
    activating" while the merchant is not `ACTIVE`. Update `lib/help-guide.ts`, the setup
    checklist step's copy and the onboarding payment step. New copy follows `storeKind()` and
    `BRAND_NAME`.

13. **Legal, in the same PR:** add Cashfree Payments India (India) to the Privacy Policy's
    `#processors` with what it gets (buyer phone and order amount, for the store), and mention
    Cashfree beside Razorpay in the Terms and the refund page where Razorpay is named.

14. **Rules file:** add a "Connect Cashfree" paragraph to `.cursor/rules/drops-orders.mdc`, run
    `npm run sync:agent-rules`, and add `lib/cashfree-*.ts` to its globs.

## Tests

- Vitest: auth-link request shape, state sign/expiry/tamper, token-response parsing, the 1-hour
  refresh window and the 401 retry, the amount round trip (`paiseToRupees` → `rupeesToPaise`,
  sub-paise throws), webhook signature checked before lookup (a bad signature never touches
  Prisma), verify refusing an unpaid, wrong-amount or foreign `order_id`, and refund-id stability
  across retries.
- DB tests (`*.db.test.ts`): two concurrent refreshes → one network call; a capture via the
  webhook and via verify credits DailySummary once; switching gateways clears the other one's
  columns.
- Playwright: the Connect Cashfree button appears only when the env is set. Add a cross-tenant
  case to `e2e/tenant-isolation.spec.ts`: vendor B's session with vendor A's `state` → 404,
  nothing stored on A; B cannot start a Cashfree order on A's order token.
- `rg -l "toFixed" --glob '!lib/upi.ts' …` stays empty.

## Rollout

1. Sandbox: connect a test store → test order → paid via verify. Close the tab mid-payment and
   check that the order is still paid through the webhook. Refund it. Unlink from Cashfree's
   dashboard and check that `merchant.unlinked` clears the tokens.
2. Production credentials (`CASHFREE_MODE=production`; any other value means sandbox): one real seller who asked for Cashfree →
   ₹1 order → refund.
3. Only then mention Cashfree in founder outreach and the setup checklist. Demo stores never
   connect.

## Related

- `docs/RAZORPAY_PARTNER_PLAN.md`: the pattern this follows.
- PayU co-branded OAuth (docs.payu.in, "Co-Branded Onboarding") is the next candidate. It returns
  the merchant's key and salt rather than a bearer token, and needs PayU's account manager to
  enable the scope. If PayU happens, revisit decision B (gateway-neutral columns) first.

## As built (20/12/2026)

Where the code differs from the plan above:

- **State.** Cashfree caps `state` at 64 characters, so it carries only a 32-character nonce. The
  vendor id and expiry ride in a signed cookie (`awz_cf_oauth`, 10 minutes, path
  `/api/vendor/payments/cashfree`) beside the same nonce (`createCashfreeState` / `readCashfreeState`).
- **Option A, plus shared helpers.** The Cashfree columns sit beside Razorpay's, as decided. But
  `razorpayPaymentId` was the "paid online" test in about twenty places, so those now go through
  helpers in `lib/payment-issue.ts` (`paidOnlineVia`, `onlinePaymentKey`, `onlineRefundId`,
  `refundFromLabel`) and `lib/online-gateway.ts` (names in copy). Availability lives in
  `lib/online-payment.ts` (`onlineGateway`, `isOnlinePaymentEnabled`, `findStorefrontOrderForPayment`),
  moved out of `lib/storefront-razorpay.ts`.
- **Payment key.** A Cashfree payment is known as `cf_<cashfreeOrderId>` (one success per Cashfree
  order), so verify and the webhook never look like two payments. A paid Cashfree order always has
  `cashfreePaymentId`: Cashfree's `cf_payment_id`, or the order id while that isn't known yet.
- **Wire names kept.** The cancel dialog still sends `refund: "razorpay"`, which now means "refund
  through the store's gateway". The issue record (`lib/razorpay-issue.ts`) gained a `gateway`.
- **One gateway per store** is enforced on every way in: Connect Cashfree revokes and clears Razorpay,
  Connect Razorpay and saving keys revoke and clear Cashfree, Disconnect removes whichever is there.
- **Found on the way:** `PATCH /api/vendor` returned the encrypted Razorpay OAuth tokens to every
  staff role. `SETTINGS_SECRET_OMIT` now leaves out both gateways' token columns.

To confirm in the sandbox before production (each is one constant or one line):

1. Token calls: does `/oauth/token` want the `oauth-client-secret` header we send (`partnerRequest`)?
2. Webhook key and event names: partner API key or client secret
   (`CASHFREE_PARTNER_WEBHOOK_SECRET` overrides); `PAYMENT_SUCCESS_WEBHOOK` vs `payment.success`; whether
   a payment webhook carries `merchant_id`.
3. PG calls take the OAuth access token as `Authorization: Bearer` with no `x-client-id`.
4. `CASHFREE_PG_API_VERSION` (`2025-01-01`; the docs list newer).
5. Refunds: what a repeated `refund_id` answers, and that `GET /orders/{id}/refunds` lists them.
6. The Cashfree order has no expiry tied to our 15-minute hold; a late payment is caught by the
   `paid_late_oversold` / `paid_after_cancel` path as with Razorpay.

Not done: a Playwright cross-tenant case (the new public routes are keyed on `orderToken` + slug like
Razorpay's; Settings uses the existing `/api/vendor/payments`), revoking the Cashfree link on account
deletion (Razorpay's OAuth link isn't revoked there either), and a legal-version bump for the Privacy and
Terms wording.
