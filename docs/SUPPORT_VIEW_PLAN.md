# Read-only support view plan

Status: step 1 shipped in #269; step 2 (Orders tab and one bill, `logSupportView`) built 2026-12-01 (#290); step 3 (Menu, Pre-orders and Settings tabs, "Ask the owner for access" email) built 2026-12-02. Written 2026-11-24.

Why: when a seller writes in about an order ("the buyer says she paid, why is it still unpaid?", "my
total for Saturday looks wrong"), support has no way to see the store as the seller does.
`requireVendorRole` (`lib/rbac.ts`) only follows the caller's own `StaffMember` rows, and platform
`ADMIN` / `SUPER_ADMIN` doesn't widen that. The `/admin/*` pages read across stores, but only counts
and dates (`lib/admin-store-health.ts`). Today support has three options: ask for screenshots, ask for
the CSV export (Starter plan only), or query Neon directly. The last one skips every rule in the app
and leaves no record.

This plan adds a **read-only** view of one store's orders, menu and settings. It works only while the
store's owner has switched support access on, and it hides buyer PII. Every view is recorded, and the
owner can see that record.

## Decisions

1. **Read-only, never "sign in as the seller".** Support can't impersonate a store. Swapping the
   session or setting `awz_vendor` would let support make sales, take orders, change prices and reach
   billing as the owner. It would also give every write route a second kind of caller to handle. The
   support view is a separate set of pages and server functions with their own allowlist selects. It
   never calls `requireVendorRole`, never sets the `awz_vendor` cookie and contains no write
   handlers. If support has to change something, they tell the owner what to tap.
2. **Owner consent first, every time.** Access needs a live `SupportAccessGrant` row, and only the
   store's OWNER can make one, from Settings → Help from support. Support can't grant access to
   itself, and a platform role is not consent. The owner picks how long it lasts: 24 hours
   (the default) or 7 days. 7 days is the most allowed.
3. **Expiry is computed on read (no timers).** A grant is live while `now < endsAt` and
   `revokedAt` is null. Nothing is written when it expires, and no cron job or worker is involved.
   This follows the "no timers" rule in CLAUDE.md, so Neon can still sleep.
4. **SUPER_ADMIN only, like `/admin/vendors`.** `requirePlatformRole("SUPER_ADMIN")` runs before
   anything else. SALES and ADMIN (outreach) never see it. A separate `SUPPORT` platform role is an
   open question (below). It isn't needed while support is the founder.
5. **Buyer PII never reaches the support view.** The view leaves out `customerPhone`,
   `customerName`, `deliveryAddress`, `upiRef` (UTR), `notes` (free text that often holds a name or
   address), `paymentProofUrl`, the buyer's `Customer` row and email, and cost price (`costInPaise`
   is MANAGER/OWNER only). It shows the last 4 digits of the buyer's phone (`lastFourDigits` from
   `lib/phone.ts`), the same limit as the CSV export and log lines, so support and the owner can
   agree on which order they mean. The owner's own contact details are already on `/admin/vendors`
   and are not repeated here.
6. **Every view is logged, and the owner sees the log.** Each page load writes one `SupportAccessLog`
   row: grant, admin user, vendor, which screen, and when. No query strings and no buyer data. Under
   the switch in Settings → Help from support, the owner sees "Support looked at your orders on
   24/11/2026, 15:30" for the last 20 entries.
7. **Never reuse the seller's list functions.** `listVendorTransactions` (`lib/transactions-list.ts`)
   uses `include: { orderItems: true, receipt: true }`, so it returns whole rows, PII included.
   Support reads go through a new `lib/support-view-server.ts` that has only hand-written `select`
   allowlists, the same approach as the public storefront surface.
8. **No grant means an explanation, not a 404.** A SUPER_ADMIN already sees every store on
   `/admin/vendors`, so hiding that the store exists would hide nothing. Without a live grant, the
   page says "Support access is off for this store. Ask the owner to turn it on in Settings → Help
   from support" and reads nothing else. A vendor id that doesn't exist is still a 404.
9. **No billing gate.** These are reads, so `requireActiveBilling` doesn't apply. A locked store is
   often the one that needs support.

## Data model (one migration)

```prisma
model SupportAccessGrant {
  id              String    @id @default(cuid())
  vendorId        String
  vendor          Vendor    @relation(fields: [vendorId], references: [id], onDelete: Cascade)
  grantedByUserId String    // the OWNER who switched it on
  startsAt        DateTime  @default(now())
  endsAt          DateTime
  revokedAt       DateTime? // owner tapped "Turn off now"
  createdAt       DateTime  @default(now())
  logs            SupportAccessLog[]

  @@index([vendorId, endsAt])
  @@map("support_access_grants")
}

model SupportAccessLog {
  id          String             @id @default(cuid())
  grantId     String
  grant       SupportAccessGrant @relation(fields: [grantId], references: [id], onDelete: Cascade)
  vendorId    String             // denormalised for the owner's list
  adminUserId String
  view        String             // "orders" | "order" | "menu" | "drops" | "settings"
  createdAt   DateTime           @default(now())

  @@index([vendorId, createdAt])
  @@map("support_access_logs")
}
```

A store has at most one live grant. Switching it on while one is live extends that grant's
`endsAt` and doesn't add a row. Deleting a store cascades both tables. `prisma migrate deploy`
against Neon has to finish **before** the PR merges (CLAUDE.md, "Schema changes ship as migrations").

Retention: the daily retention cron (`lib/retention-server.ts`) also deletes grants that ended more
than 1 year ago, and their logs with them. This adds no new schedule. The Privacy page states the
1-year figure.

## What the support view shows

`/admin/vendors/[id]/support` is a server-rendered page with tabs and no client fetches:

| Tab | Shows | Never shows |
| --- | --- | --- |
| Orders | The same filters as `/transactions` (date range, source, status), 50 per page: bill number, IST date and time, source (counter / storefront / menu order / drop), payment method and status, "buyer said paid" / "not received" / handed over flags with their times, subtotal, discount and offer name, delivery fee, tax, total, buyer phone last 4 | Buyer name, phone, address, UTR, notes, payment screenshot |
| Order (one bill) | All of the above plus lines: name snapshot, size, qty, price, line discount, free gift flag; the drop it belongs to; the receipt's public token **not** shown | Cost price, anything in the Orders "never" column |
| Menu | Name, category, price, sizes and their prices, available / archived, stock left (derived, `lib/inventory.ts`), tags, live offers | Cost price, stock purchase costs |
| Pre-orders | Each drop: title, status, cut-off, items with cap and sold count (derived, `lib/drops.ts`) | Buyer lists |
| Settings | Publish / menu orders / pay on delivery / Razorpay connected yes-no / WhatsApp opt-ins on or off / theme / store link | Razorpay keys or secrets, WhatsApp numbers, Instagram handle beyond what the public store shows |

Money is shown with `formatINR`, dates with `formatIstDateTime`. The page uses store wording
(`storeKind()`), so support reads "Products" for a goods store, the same word the seller reads.

Each tab load runs `liveSupportGrant(vendorId)` (one indexed read) and then writes its log row. Both
happen before any store data is read. (Built as `liveSupportGrant` + `logSupportView`; there is no
separate `assertLiveGrant`.) The buyer's phone is cut to its last 4 digits in SQL, so the full number
never reaches the support request; one bill opens by its number (`?bill=`).

## Seller side

Settings → **Help from support**, a new section in the single settings list, OWNER only (MANAGER and
CASHIER don't see it):

- Off: "Let AwaazDo support see your orders, menu and settings to help you. They can't change
  anything or see your buyers' names, phone numbers or addresses." The button reads "Turn on for 24
  hours", and there's a "7 days" choice.
- On: "Support can see your store until 25/11/2026, 15:30." A "Turn off now" button, then the view
  log (decision 6).
- `POST /api/vendor/support-access { hours: 24 | 168 }` and `DELETE /api/vendor/support-access`,
  both `requireVendorRole("OWNER")`, compound `where: { id, vendorId }` on the revoke.
  `GET /api/vendor/support-access` returns the live grant and the last 20 log rows.

`lib/help-guide.ts` gets an entry ("How do I let support look at my store?"). The Privacy page
(`app/(marketing)/legal/privacy/page.tsx`) gets a paragraph: what support can see, that the owner
decides, the time limit, the log, and the 1-year retention.

Support asks for access over WhatsApp or email: "Can you turn on Help from support in Settings for
24 hours?". v1 has no request button in the app (see phase 3).

## Steps

1. **Grant + log + seller switch.** Migration, `lib/support-access.ts` (pure: `grantIsLive`,
   duration rules), `lib/support-access-server.ts` (create / extend / revoke, `liveSupportGrant`,
   `logSupportView`), the three `/api/vendor/support-access` handlers, and the Settings section.
   Nothing on the admin side yet, so this can ship and be tested on its own.
2. **Orders view.** `lib/support-view-server.ts` with the Orders and Order selects,
   `/admin/vendors/[id]/support` (Orders tab plus the single bill), and a "Support view" link on each
   `/admin/vendors` row, shown only while that store has a live grant (one `groupBy` for the rows
   already on screen).
3. **Menu, Pre-orders, Settings tabs**, plus an optional "Ask for access" button on `/admin/vendors`
   that emails the owner (`lib/email.ts`) a link to the Settings section. The email asks; it never
   grants.

## Tests

- **Unit (Vitest):** `grantIsLive` around `endsAt` and `revokedAt`; a test that walks every select in
  `lib/support-view-server.ts` and fails on any key in a denylist (`customerPhone`, `customerName`,
  `deliveryAddress`, `upiRef`, `notes`, `paymentProofUrl`, `costInPaise`, `customer`, `email`,
  `phone`), so a later field addition can't leak quietly.
- **E2E (Playwright, throwaway Postgres):**
  - Owner turns support access on, a SUPER_ADMIN opens the Orders tab: 200. The page shows the bill
    number and the last 4 phone digits, and the response HTML doesn't contain the buyer's full phone,
    name or address.
  - No grant / revoked grant / `endsAt` moved into the past: the "access is off" state, and no log
    row written.
  - ADMIN, SALES and plain USER accounts: refused.
  - A MANAGER of the store can't create or revoke a grant (403). An OWNER of store B revoking A's
    grant gets 404 (`e2e/tenant-isolation.spec.ts`).
  - The owner's log lists the view after it happens.
  - The new `/api/vendor/support-access` routes join the self-extending API auth sweep (#227): they
    must 401 when signed out.
- `npm run perf:budget`: the Settings section is one small client component. `/admin` pages are
  outside the seller bundle.

## Rule file

When step 1 lands, add a short "Support view" section to `.cursor/rules/admin-growth.mdc` (the
decisions above in five lines, pointing here), then run `npm run sync:agent-rules`. CLAUDE.md gets one
line under Tenant isolation: "Support reads one store only through `lib/support-view-server.ts`,
under a live owner grant; never through `requireVendorRole`."

## Open questions

1. **Last 4 of the buyer phone, or nothing?** The plan shows last 4 (the CSV and log-line limit). If
   that's still too much, bill number plus date is usually enough to agree on an order.
2. **A `SUPPORT` platform role?** Only once someone besides the founder answers sellers. Until then
   SUPER_ADMIN is the support role, and adding a role later only changes the gate.
3. **Should MANAGER be able to grant?** The plan says OWNER only, because the owner is who agreed to
   the terms.
4. **Tell the owner on each view?** A push notification per view would be noisy. The log in Settings
   is likely enough, but a one-time "Support opened your store" push per grant is cheap if sellers
   want it.

## Not in this plan

Writing anything on the seller's behalf, signing in as the seller, seeing buyer contact details,
exporting a store's data from the admin side, and access without the owner's consent (for example a
legal request goes through Neon by hand and is recorded outside the app).
