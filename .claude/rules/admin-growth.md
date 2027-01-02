---
description: Feedback, owner survey, admin pages, referrals, demo stores and outreach, moved from CLAUDE.md
paths: ["app/admin/**","app/api/admin/**","app/api/internal/**","app/api/demo-claim/**","app/api/survey/**","app/api/vendor/survey/**","app/(auth)/claim/**","app/claim-store/**","app/api/claim-store/**","components/admin/**","components/referrals/**","components/survey/**","lib/demo-*.ts","lib/referral*.ts","lib/affiliate*.ts","app/go/**","lib/owner-survey*.ts","lib/order-feedback*.ts","lib/admin-*.ts","lib/sales-*.ts","lib/gtm-timeline.ts","lib/activation-funnel.ts","lib/seller-heartbeat.ts","lib/order-funnel.ts","lib/outreach-message.ts","content/admin-nudges/**","scripts/**"]
---

<!-- Generated from .cursor/rules/admin-growth.mdc by scripts/sync-agent-rules.mjs. Edit the source, then re-run. -->

# Feedback

Moved out of CLAUDE.md so it loads only when matching files are in play. CLAUDE.md keeps the cross-cutting rules.

## Customer feedback

Rules in the header of `lib/order-feedback.ts` (pure), database side in `lib/order-feedback-server.ts`.
A buyer rates a handed-over order once, on its order page (`POST /api/s/[slug]/orders/[token]/feedback`,
IP-limited; 1 to 5 stars, optional comment ≤ 500 chars; `OrderFeedback`, unique per transaction). Not
sample orders. The seller sees it on the order card and in Settings → Customer feedback (the board drops
old orders, so the push links there). Push and logs never carry the comment. The public store gets only
the average and count, from `PUBLIC_RATING_MIN` (5) ratings, not on demo stores, computed on each render:
no timers, nothing cached on `Vendor`. There are no per-item ratings.

## Owner survey

Rules in the header of `lib/owner-survey.ts` (pure), database side in `lib/owner-survey-server.ts`. An OWNER
of a real store answers once, changeably, in Settings → Tell us what's hard (`PUT /api/vendor/survey`,
`OwnerSurveyResponse`, one row per store): which problems, which hurts most, orders a week, the most they can handle, what they would
pay, an optional comment. `/orders` shows a prompt until answered, once per browser session ("Not now" snoozes it for 14 days on that device); Help lists it too.
`/admin/survey` (SUPER_ADMIN) ranks the problems to decide what to build; `/admin/vendors` shows one store's
answers beside its price. Answers never set a price by themselves, and `SURVEY_USE_NOTICE` tells the owner they
may inform it: keep it on the form. Pain keys are stored, so retire one rather than renaming it. The comment is
free text: never in a log. Read on page render only: no timers.

The same questions are public at `/survey` (no sign-in, `noindex`, `POST /api/survey`, 5 per IP per hour), for
sellers with no account. `PublicSurveyResponse` holds the answers and nothing else: no store, name, number or IP.
`/admin/survey` counts them apart from the stores', because anyone can answer twice, and they never inform a price.

Once sent, the form answers with a film for the top pain (`lib/survey-film.ts`): on `/survey` that pain's Reel
(kitchen first, the other stores' versions linked by name, since the survey asks no store type) and "Start your free store";
in Settings the Help film the kitchen Reel is cut from, when the store is offered it. A pain no film shows keeps the
plain thank-you. Only published files go into the page; nothing about the answers comes back from the server.

## Admin shell and Today (`/admin`)

- **Sidebar** (`app/admin/layout.tsx`, `components/admin/AdminSidebar.tsx`): every `/admin/*` page shares it. Which links a
  role sees is the one table in `lib/admin-nav.ts`, which must mirror each page's own `requirePlatformRole` guard (the layout
  only checks SALES+; pages keep their guards; `e2e/admin-access.spec.ts` asserts sidebar = server). A new admin page joins
  that table and the spec. Badges (at risk, pipeline queue, Instagram claims) are `unstable_cache` 60 s, only for links the role
  sees (`lib/admin-nav-badges-server.ts`). No `loading.tsx` under `app/admin`: it would turn the role 404 into a 200.
- **Today** (`app/admin/page.tsx`, rules in the header of `lib/admin-today.ts`): every number is derived from the loaders
  `/admin/metrics` uses (`getAdminMetrics`, `loadOrderFunnel`, `loadSellerHeartbeat`, with `days` 7 or 30 via `?period=`), so
  the two pages agree for 7 days. Each section streams in its own `<Suspense>` after the role check and shows its own error
  (`settle`). SUPER_ADMIN: four cards (free access ending = `trialEndsAt` within 30 days while `billingAccess` is "trial"),
  Nudge / Nudge all (a dialog of one wa.me link per store; nothing opens or sends by itself) and Ctrl/Cmd+K search
  (`GET /api/admin/search`, SUPER_ADMIN, stores via `listAdminVendors`, orders by AWZ bill prefix, no contact fields, Zod in
  and out, `ApiResponse<T>` from `lib/api-response.ts`). ADMIN: no free-access card, nudges or search. SALES: their own
  demo-store tiles and queue and their earnings only (`loadSalesToday`).

## Admin decision pages (`/admin/metrics`, `/admin/bets`)

Platform ADMIN, read on page render only (no timers, no polling). Design notes: `docs/admin-redesign/`.

- `/admin/metrics` has the weekly cards, the order leak map (`lib/order-funnel.ts`) and the seller heartbeat (`lib/seller-heartbeat.ts`).
  All windows are the last 7 complete IST days (`ADMIN_METRICS_CONFIG.windowDays`).
- `/admin/bets` has three parts:
  - the Bet Board: `AdminBet`, a hypothesis tied to one metric key in `BET_METRICS` (`lib/admin-bets.ts`), the same 7-day numbers as `/admin/metrics`;
  - the GTM timeline: 60 days of paid bills and GMV, with `AdminTimelineMarker` rows plus derived demo-created and first-paid markers (`lib/gtm-timeline.ts`);
  - activation by city: demo created → claimed → first paid bill, read from `DemoAuditLog` (`lib/activation-funnel.ts`).
- `/api/admin/bets/**` and `/api/admin/timeline-markers/**` are ADMIN routes. They parse their answers through Zod output schemas
  (`betOutputSchema`, `markerOutputSchema`) before sending, the only routes that do.
- A bet target is an integer in the metric's unit: basis points for a share, a count, or paise.
- Nudge and Remind (wa.me links to the seller, copy in `content/admin-nudges/`) are SUPER_ADMIN only.

## Support view (`/admin/vendors/[id]/support`)

Read-only, SUPER_ADMIN only, and only while the store's OWNER has Settings → Help from support on (grant rules in the
header of `lib/support-access.ts`, view rules in `lib/support-view.ts`, plan `docs/SUPPORT_VIEW_PLAN.md`). Each screen
load runs `liveSupportGrant` then `logSupportView` before any store read; no grant shows "access is off" and logs nothing.
Reads go only through `lib/support-view-server.ts` with the allowlists in `lib/support-view-selects.ts` (a Vitest denylist
walks them): no buyer name, phone, address, UTR, notes, screenshot or cost; the phone's last 4 are cut in SQL. Never
`requireVendorRole`, never the `awz_vendor` cookie, no write routes. Tabs (`?tab=`): Orders with one bill (`?bill=`), Menu
("Products" by store kind; stock left and sold counts through the seller's own functions), Pre-orders, Settings (switches
only: UPI ID, Razorpay, WhatsApp number, Instagram, group link and riders reach it as yes / no or a count, worked out in SQL).
`/admin/vendors` links to it only while a grant is live (`storesWithLiveGrant`); otherwise "Ask the owner for access" (and the
off page) emails the store's owners a link to `/settings/support` (`POST /api/admin/vendors/[id]/support-access-request`,
SUPER_ADMIN, 2 a day per store): it asks, it never grants.

## Referrals ("Refer a seller")

Stores refer other stores; buyers are not part of it. Rules in the header of `lib/referral.ts`
(pure), database side in `lib/referral-server.ts`; design in `docs/REFERRALS.md`.

- The code is the referrer's slug: `/sign-up?ref=<slug>`, shared from Settings → Refer a seller
  (OWNER: link, wa.me text, story image) and carried by the "Powered by AwaazDo" footer on
  `/s/[slug]`, the buyer's order page and `/r/[token]` (not on demo stores). The sign-up page keeps
  the code in localStorage for 30 days and posts it as `ref`.
- `POST /api/auth/register` sets `Vendor.referredByVendorId` once (`resolveReferrerForSignUp`:
  unknown, inactive, demo or self-referring stores are ignored, sign-up never fails over a code)
  and gives a `REFERRED_TRIAL_DAYS` (60) trial instead of 30.
- **Paid in free time, never cash.** The referred store's first `subscription.charged` with a
  positive amount earns one `ReferralReward` (1 month, 2 for yearly; unique per referred store;
  ≤ 12 months per referrer per rolling year), inside `recordSubscriptionEvent`'s transaction.
- **No timers.** A referrer on the trial or locked with no live subscription gets `trialEndsAt`
  moved forward at once. Otherwise the reward is banked (`EARNED`) and `create-subscription`
  redeems it into `trialEndsAt` just before computing `start_at`.
- **A paying referrer's months are refunds.** Razorpay can't skip or discount a UPI AutoPay charge,
  so the referrer's own next `subscription.charged` uses banked months (`creditForCharge`: monthly
  refunded in full, yearly 1/12 per month) and records a `ReferralCredit` in the same transaction;
  the webhook then refunds it on the platform account (`settleReferralCredit`, row-locked, matched
  by `notes.referralCreditId` so it never refunds twice). A refusal stays PENDING with a retry on
  `/admin/referrals`; the webhook never 500s over it. A charge refunded in full earns its own
  referrer nothing, and `/admin/earnings` nets the refund out.
- Admin: `/admin/referrals` (SUPER_ADMIN) and two figures on `/admin/metrics`.
- DB tests: `npm run test:referrals:db` (throwaway `DATABASE_URL`).

## Partners (affiliates, cash)

People who don't sell on AwaazDo bring sellers for a cash share. Rules in the header of `lib/affiliate.ts` (pure),
database side in `lib/affiliate-server.ts`, plan in `docs/AFFILIATE_PROGRAM_PLAN.md` (phase 1 built).

- `/go/<code>` (`app/go/[code]/route.ts`, public, robots-disallowed) sets the `awz_via` cookie (code + open time,
  30 days) and redirects to `/` or a safe `?to=` path. **It reads no database**: keep it that way, a click must not
  wake Neon. No click counting.
- `POST /api/auth/register` writes one `AffiliateReferral` per store (never changed) when the cookie names a partner
  that isn't stopped and isn't the person signing up; the store gets the usual `TRIAL_DAYS`, not `REFERRED_TRIAL_DAYS`
  (only a seller referral gets the longer trial, decided 2026-12-21). With a store `?ref=` too,
  the link opened last wins (`pickSignUpSource`; the form sends `refAt`), so a store is never both.
- **Terms are per partner and configurable**: `shareBps` (≤ 50%) and `shareMonths` (1–60, null = as long as the store
  pays), copied onto the `AffiliateReferral` at sign-up so a change never rewrites past earnings. The new-partner form
  starts at 10% for as long as the store pays (`AFFILIATE_DEFAULT_SHARE_BPS`, `AFFILIATE_DEFAULT_NO_END`).
- Earnings are derived on read: `storeEarnings(charges, { shareBps, months })` (shared with interns) over
  `loadChargesByVendor` (referral refunds netted). Payable = earned on charges ≥ 30 days old − Σ `AffiliatePayout`.
  Payouts are recorded by hand (gross, TDS, net, our UTR); nothing moves money, no timers. A payout needs payable
  ≥ ₹500 and ≤ payable, rechecked under a row lock; one UTR per partner (rule 8).
- Partners are archived, never deleted (rule 9, `archivedAt`, `POST`/`DELETE …/[id]/archive`): refused while anything
  is payable or held; an archived partner owed money again shows on the main list until paid.
- `/admin/affiliates` and `/api/admin/affiliates/**` are SUPER_ADMIN only.
- **The partner's own page, `/partner`** (rule 10, `lib/partner-login-server.ts`): an ordinary account linked by
  `Affiliate.userId` (one each way). Linked only through a single-use sign-in link a SUPER_ADMIN makes on the card
  (`POST`/`DELETE /api/admin/affiliates/[id]/login`; SHA-256 on the row, 7 days, a new one voids the old). Redeemed on
  `/partner-invite/<token>` (public; `POST /api/partner-invite` makes a store-less account, `…/accept` links the
  signed-in one; a dead link never says whether an email has an account). `/partner` reads only the signed-in
  account's partner (`loadPartnerDashboard`): links + QR + Reel links, balance, payouts, and per store only name,
  dates and `partnerStoreStatus`, never contacts, orders, plan or amounts; no partner → 404. `/home` sends a store-less
  partner there. No loading.tsx under `app/partner`.
- **Partner terms and statement** (rule 11, `lib/partner-terms.ts`, `lib/partner-terms-server.ts`): one versioned text
  (`PARTNER_TERMS_SECTIONS` + `PARTNER_TERMS_VERSION`; bump the version for any change to what either side agrees to),
  public at `/partner-terms`. Accepting on `/partner` (`POST /api/partner/terms { version }`, only the current version,
  only while `PARTNER_TERMS_ACCEPTING=1`) writes one `AffiliateTermsAcceptance` per partner and version (share snapshot,
  never deleted, outlives the login) and emails the partner the record and the full text (`sendPartnerTermsEmail`, HTML +
  text, to the account's own address; `POST /api/partner/terms/email` resends, 3/day). `/partner/statement` is
  `loadPartnerDashboard` laid out for print / Save as PDF: nothing the page doesn't show. The admin card shows the status.
- **Ending a partnership** (rule 12, `lib/partner-ending.ts`, `lib/partner-ending-server.ts`): final. A SUPER_ADMIN records it
  on the card ("End the partnership": who ended it, a reason for a conduct ending, the code typed out, then a confirm;
  `POST /api/admin/affiliates/[id]/end`). One `AffiliateEnding` per partner (unique, never deleted or cleared) with the
  balance snapshot at that moment; it stops the link, the Stop switch can't resume it (409 `affiliate_ended`) and sign-up
  ignores the partner. Stores already brought keep earning; a conduct ending voids nothing (a later, separate action). The
  final statement email (`sendPartnerFinalStatementEmail`, HTML + text, figures from the snapshot) goes to the linked
  account, else `Affiliate.email`; none → recorded anyway, the card says so; `…/end/email` resends. The reason is free text:
  never in a log. `/partner` and `/partner/statement` say it ended; an ended partner can't accept new terms.
- **Welcome email with the sign-in link** (rule 13, `lib/partner-welcome.ts`, `lib/partner-welcome-server.ts`): "Email a
  sign-in link" on the card opens a confirm showing the partner's saved email, then `POST …/[id]/login { confirmEmail }`
  makes the link and sends `sendPartnerWelcomeEmail` (HTML + text: their /go link, share, the link's expiry, the terms;
  "new sign-in link" wording when they already sign in). Sent only if `confirmEmail` still equals `Affiliate.email` (else
  409 `partner_email_changed`); no saved email (409 `no_partner_email`) or an ended partner (409 `affiliate_ended`) is
  refused before the old link is voided. A failed send keeps the link (`emailed: false`) to copy by hand. "Make a link to
  copy" (no body) sends nothing, as before. The link is never logged.
- **Payout details** (rule 14, `lib/partner-payout-details.ts`, `lib/partner-payout-details-server.ts`): the partner enters them
  on `/partner` (`PUT /api/partner/payout-details { payTo?, tax? }`, 10/hour; each part replaces only itself): a UPI ID or a bank
  account (holder, number typed twice, IFSC), and optionally PAN + name on it + GSTIN (must carry the same PAN). PAN is optional
  until TDS applies. One `AffiliatePayoutDetails` row per partner, its own table: the UPI ID / account number and the PAN are
  AES-256-GCM (`lib/secret-box.ts` with `PARTNER_DETAILS_ENCRYPTION_KEY`, not the payment key; AAD = partner + field); only masks
  are plain. Unset key → 503 `payout_details_unavailable` and the form says so. Every save emails the sign-in address the masked
  values (`sendPartnerPayoutDetailsEmail`, HTML + text) after the commit. Replacing an account sets `accountChangedAt`: the card
  and the payout form warn for 7 days (warn, never block). The card shows masks; "Show payout details"
  (`POST …/[id]/payout-details/reveal`, SUPER_ADMIN, 30/hour, `no-store`) writes an `AffiliatePayoutDetailsReveal` (who, when)
  before decrypting. The payout form shows pay-to, PAN yes/no and this financial year's gross; TDS stays manual. Archive deletes the
  account (`accountRemovedAt`), keeps PAN, name and GSTIN. Never log, return in an error or send to Sentry a full value.

## Internal demo stores (founder outreach)

`/api/internal/demo-stores` (POST create, GET / DELETE `/{external_ref}`, POST `/{external_ref}/handover`)
builds a prospect's demo store in one call; full contract, OpenAPI and a sample curl in
`docs/INTERNAL_DEMO_STORES.md`. Auth is `x-internal-api-key` = `INTERNAL_API_KEY` (≥ 32 chars, server
only; unset → 401), not `requireVendorRole`. Rules live in `lib/demo-store.ts` (+ `lib/demo-store-schema.ts`):

- A demo store is a normal `Vendor` with `isDemo`, `demoExternalRef` (idempotency key) and one OWNER, the
  internal `DEMO_OWNER_EMAIL` user. Created in one transaction; nothing is sent (no WhatsApp, email, push).
- UPI is always `demo@upi`; payment-credential keys or VPA-looking values anywhere → 400. Sample phones must
  match `9199999xxxxx`. Sample orders carry `Transaction.isSample`: never in `DailySummary`, not billable
  (`billableTxnWhere`), not in `/admin/metrics`. Demo vendors can't subscribe and have no trial.
- Display only: "(DEMO)" via `displayStoreName()` (storefront, app shell), `noindex` on `/s/[slug]`.
- Handover stores a SHA-256 claim token (7 days); `/claim/[token]` → `POST /api/demo-claim` creates the
  prospect's User (or, if the email already has an account, adds the store to it after checking that
  account's password), moves OWNER, flips `isDemo`, clears `upiId`, starts the trial, sends the owner through setup
  (`onboardingDone: false`), and archives
  (`archivedAt`, hidden from board / transactions / CSV) or deletes the samples.
- Every create, delete, handover and claim writes `DemoAuditLog`; its "create" rows are the 20/day limit.
- **Admin GUI:** the same create / claim link / delete on `/admin/demo-stores` (+ `/new`), for any
  platform ADMIN through `/api/admin/demo-stores/**` (`lib/admin-api.ts`; audit actor `admin:<User.id>`,
  so the limit is per admin). `/new` also builds a store from one description (`GenerateDemoStoreCard`,
  `POST …/generate`, SALES+, rules in `store-builder.mdc`, "Instant demo store"); self-made public stores (`try-` refs,
  actor `try`) never enter this pipeline or the activation funnel. SUPER_ADMIN invites admins on `/admin/admins` with one-time links
  (`lib/admin-invites.ts`, `/admin-invite/[token]`); an ADMIN sees only the demo-store and metrics pages.
  Each demo store and claim link has a "Message on WhatsApp" wa.me button with an editable pre-filled
  message (`lib/outreach-message.ts`) to the seller's saved business number; nothing is sent server-side.
  The new store's page also has "Message on Instagram" when a handle was entered: Instagram takes no text in a
  link, so it copies the message and opens `ig.me/m/<handle>` (`instagramDmUrl`, `lib/instagram.ts`) for the admin to paste.
  The Today queue card has the same "Instagram" button (key I) when the store's handle is usable (`handlers.open(…, "instagram")`):
  a claim link is made first if the message asks for one, the copy starts inside the tap (`copyTextLater`, `lib/clipboard.ts`),
  and it records "sent" like Send.
  Every outreach message box (queue card, store list, bulk send, the new store's page) has "Add a video"
  (`ReelPicker`): a pain-point Reel's `/v/<id>` page link becomes the message's last line (`withReelLink`), the
  lead's row first (`painReelStoreFor`: food → kitchen, Clothing → clothing, else jewellery). Hidden while no Reel is published.
  Making a claim link here also emails it to the seller (`sendDemoClaimEmail`), and the response says whether it
  went (`emailed`). The internal API's handover still sends nothing.
  A platform ADMIN (never SALES) can instead "Set up their login" (`POST …/handover/login`, `handOverWithLogin`):
  they pick a new account's email and password (`lib/handover-password.ts` suggests one) and the store is handed
  over at once through the same `transferDemoStore` as a claim. An email that already has an account gets 409
  `email_in_use` (send a claim link). The password is shown once to copy, never returned, logged or sent by us.
- **Outreach pipeline** (`docs/admin-pipeline.md`, `lib/demo-pipeline.ts` pure, `lib/demo-pipeline-server.ts`):
  `/admin/demo-stores` opens on a Today queue, one store at a time. Status, follow-ups, stale archiving and queue
  order are derived from `DemoPipeline`'s dates on every read: **no cron**, and a claim stops follow-ups because `isDemo`
  flips. Every action writes a `DemoAuditLog` row whose payload holds what it replaced (never contact details), which
  is what Undo restores. The page's delete is soft (`deletedAt` + `Vendor.isActive = false`); only the internal API
  deletes for real. A claim link needs the seller's saved email, so the first invite carries the store link only.
  The four tiles filter the list (`?status=built|sent|expired|claimed`, `lib/demo-pipeline-filter.ts`, Zod, unknown = off) on the
  server after the one read (status is derived, so not in SQL); tiles keep totals, an archived store files under its pre-archive tile
  (`filterTile`). `?view=all` and `?show=archived` sit in the URL too but only change what the client shows.
- **Sales interns:** platform role `SALES` (`USER < SALES < ADMIN < SUPER_ADMIN`), invited on `/admin/admins`.
  They see only the demo stores they built (`lib/sales-scope.ts`, ownership = the audit "create" row, or the owner
  of the Store Builder draft the store came from; earnings use the same rule, the audit row first), can't
  delete, and everything at ADMIN or above stays 404. `/admin/earnings` reports their share
  (`lib/sales-earnings.ts`: `SALES_SHARE_BPS` of what the store pays excluding GST, `SALES_SHARE_MONTHS` from
  its first charge, read from `SubscriptionEvent`); it moves no money, records no payouts and doesn't see refunds.
- **Store-builder demo store claim** (`docs/INTERNAL_DEMO_STORES.md`, "Store-builder demo stores: claim"): only stores with
  `demoExpiresAt` set, live; the signed-in claimant must verify first (`lib/demo-claim-verify*.ts`): a WhatsApp OTP via an approved
  Gupshup template, or an Instagram DM code an ADMIN confirms on `/admin/demo-claims`. Codes hashed, bound to claimant + store,
  5 tries; completing burns the verification in the transfer's transaction (`claimVerifiedDemoStore`). Audit payloads `{ method }` only.

**Fixture demo stores** (`lib/demo-fixture.ts`, `lib/demo-fixture-server.ts`): `npm run seed:demo-store --
--category=bakery|meals|wellness|crafts|jewellery|clothing --city=<city> [--name=…] [--create] [--allow-remote]` builds a clean
outreach store through `createDemoStore`, then `applyDemoFixture` adds the tagline, pictures (`public/food`,
`public/demo`), one open drop (cut-off ~2 days out, one item at 3), a "2+ → free item" plan and slots (jewellery adds colours with stock per colour and one last piece; clothing adds sizes the same way, 3:4 drawings). Idempotent,
dry run by default, demo stores only. Decisions and the review it came from: `docs/UX_REVIEW_2026-11.md`.

Also added with it, for real orders too: `MenuItem.unit` ("₹1,200 / kg" on the storefront),
`Transaction.advancePaidPaise` (order stays PENDING; the board shows "Advance paid · Balance due") and
`Transaction.fulfilAt` (shown on the board card). Nothing but the demo API writes them yet.
