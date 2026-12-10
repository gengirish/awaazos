# Internal demo-store API

Lets the founder-outreach workflow build a realistic demo store for a prospect in
one call, and later hand it over. Code: `lib/demo-store.ts` (server),
`lib/demo-store-schema.ts` (validation), `app/api/internal/demo-stores/**`,
`app/api/demo-claim`, `app/(auth)/claim/[token]`.

The same actions have a GUI for the outreach team; see "Admin GUI" below.

## Rules

- **Auth:** header `x-internal-api-key: $INTERNAL_API_KEY` (server env, ≥ 32
  chars, never `NEXT_PUBLIC_`). Unset key, missing or wrong header → `401`
  before anything is read. Nothing in the PWA calls these routes.
- **Owner:** every demo store is owned (StaffMember OWNER) by one internal user,
  `DEMO_OWNER_EMAIL`, created on first use with no password. Sign in as it
  after a password reset from `/forgot-password`. The prospect owns nothing
  until they claim.
- **Never sends anything:** no WhatsApp, SMS, email or Web Push from any of
  these routes. Handover returns a link; you send it yourself.
- **UPI** is always `demo@upi`. A body with a UPI id, bank, IFSC, card,
  Razorpay or other credential key (any depth), or a `name@bank`-looking value
  anywhere, is refused with `400 { error: "payment_details_not_allowed", field }`.
- **Sample customer phones** must match `9199999xxxxx` (optional `+`). Note:
  `99999xxxxx` numbers are not formally reserved in India. The pattern is a policy that
  keeps scraped real numbers out, not proof that a number is unallocated.
- **Money** is integer paise; prices 1 … 1,00,00,000 paise (₹1,00,000).
- **Rate limit:** 20 creates per key per rolling 24 h (counted from the audit
  log, so it fails closed). Idempotent repeats don't count.
- **Audit:** `demo_audit_logs` gets `create`, `delete`, `handover` and `claim`
  rows with the external ref, vendor id, actor (a hash prefix of the key) and
  time. No emails or phones.
- **Exclusions:** demo stores and sample orders are not in `/admin/metrics`,
  never credit `DailySummary`, are not billable (`billableTxnWhere`), cannot
  subscribe (`409 demo_store_not_billable`), have no trial (never locked), and
  `/s/<slug>` is `noindex` with a "demo store" note. The name shows as
  "<name> (DEMO)" in the store header and the app shell. There are no public
  store listings to exclude them from.
- **Can't take an order or a payment** (`lib/demo-guard.ts`, every `isDemo`
  store, outreach demos included): the server answers `403 { error: "demo_store",
  message }` before any write or Razorpay / Gupshup call to storefront and menu
  orders, Razorpay start / verify, "I've paid" and payment screenshots, counter
  sales (`/api/transactions`), `POST /api/receipts/send`, Razorpay keys and
  Connect, a new UPI id (`PATCH /api/vendor`) and the UPI QR upload. The store
  page shows a "Demo store — ordering is off" checkout button. Sample orders
  are written straight through Prisma, so they still appear, and finishing them
  on the board stays open. Claiming lifts the guard; it never turns payments on
  by itself: the owner connects their own.
- **Expiry:** a store-builder demo store with `demoExpiresAt` in the past is
  gone on every public surface (`/s/<slug>/**`, `/api/s/**`, `/d`, `/r`): 404,
  like an unpublished store, computed on each read. Null never expires (the
  stores made by this API).
- **UPI QR** on the store and order pages carries a "SAMPLE" badge while the
  store is a demo (`UpiQrImage` `sample`). The badge is small on purpose so
  the code still scans.
- **Display phone** is saved as the store's WhatsApp number with both public
  opt-ins off, so it is not shown until the owner turns it on.

## Field mapping

| Request | Stored as |
| --- | --- |
| `contact_name` (optional) | `DemoPipeline.contactName`, for outreach messages; never shown on the store |
| `profile.name` | `Vendor.name` (stored clean; " (DEMO)" is added on display) |
| `profile.category` | `Vendor.stallType` (+ `stallTypeOther`), shown as the store-type chip. Food: `home_bakery` → HOME_BAKERY ("Home bakery"), likewise `home_kitchen`, `cloud_kitchen`, `cafe`, `sweets`, `catering`; `street_food`; `general` (a kitchen). Products: `jewellery_accessories` → OTHER "Jewellery & accessories", `clothing` → CLOTHING, `wellness` → OTHER "Wellness products", `crafts_decor` → OTHER "Crafts & decor", `kirana` → KIRANA. A product category gives the store "Products" wording, the photo gallery and product emoji; **never file a non-food seller as `general`**, or every item shows 🍽️. A store filed wrong is re-filed with `npm run demo:fix-store-kind -- <slug> --category=<product category>` (dry run; `--apply` writes; demo stores only; re-picks only items on 🍽️ with no photo) |
| `profile.area` | `Vendor.city` |
| `profile.tagline` (optional) | `VendorSettings.tagline`, one line under the store name (lib/store-tagline.ts: whitespace collapsed, 2–120 characters) |
| `profile.theme` (optional) | `VendorSettings.theme`, one of `STORE_THEMES` (`orange`, `green`, `amber`, `red`, `blue`, `purple`); omitted → `orange` |
| `profile.instagram` | `VendorSettings.instagramHandle` (normalised; invalid → none) |
| `profile.display_phone` | `VendorSettings.whatsappNumber`, not public |
| `profile.languages` | `VendorSettings.voiceLang` = first of en/hi offered, else en (te/kn/ta are dormant) |
| `profile.fulfilment` | `VendorSettings.menuFulfilmentMode`: `pickup` (default) / `delivery` / `both`. Sample orders are delivery orders (no address) only for `delivery` |
| `profile.delivery_fee_paise` | `VendorSettings.menuDeliveryFeePaise` (0 … 100000, default 0) |
| `items[].name` | `MenuItem.name`; the emoji is suggested from it and the store kind (`suggestEmoji(name, kind)`: cake → 🎂, cupcake → 🧁; on a product store bracelet → 💍, hair clip → 🎀), else 🍽️ for a kitchen and 🛍️ for a product store |
| `items[].unit` | `MenuItem.unit`, shown as "₹1,200 / kg" |
| `items[].description` (optional) | `MenuItem.description`, one line for buyers (≤ 200 characters) |
| `sample_orders[]` | STOREFRONT `Transaction` with `isSample`, pickup, back-dated 47 min apart |
| `…event_date` | `Transaction.fulfilAt` |
| `…advance_paid_paise` | `Transaction.advancePaidPaise`, order stays PENDING; equal to the total → PAID |
| `…status` | `placed` / `confirmed` / `delivered` (→ paid) / `cancelled` |

An order with no advance is pay-on-delivery (CASH), so it does not show as an
expired UPI hold on the board.

## Handover

`POST …/handover` stores a SHA-256 of a 192-bit token, valid 7 days, and voids
earlier unused links for that store. It creates no account. The prospect opens
`/claim/<token>`, enters a name and password and chooses to hide or delete the
sample orders. In one transaction: the token is burned, their `User` is
created, they become OWNER, the demo account's membership and push devices are
removed, `isDemo` → false, `upiId` → null (they add their own), the 30-day
trial starts, and sample orders are archived (`archivedAt`, hidden from the
board, transactions and CSV) or deleted.

If the email already has an AwaazDo account, the page asks for that account's
password instead of a new one (no name field) and the store is added to the
existing `User`; the password is checked, never changed. A wrong password is
`401 wrong_password` and an account with no password is `409 password_not_set`
(set one with Forgot password first); either way the link stays usable. The
internal `DEMO_OWNER_EMAIL` can never claim (`409 email_in_use`). The response
sets the `awz_vendor` cookie, so an owner of several stores lands in this one.

## OpenAPI

```yaml
openapi: 3.1.0
info: { title: AwaazDo internal demo stores, version: 1.0.0 }
servers: [{ url: https://<app-host> }]
components:
  securitySchemes:
    internalKey: { type: apiKey, in: header, name: x-internal-api-key }
  schemas:
    Error:
      type: object
      required: [error]
      properties:
        error: { type: string, examples: [rate_limited, not_found, not_a_demo_store, payment_details_not_allowed] }
        field: { type: string, description: Path of the refused payment field }
        issues: { type: array, items: { type: object }, description: Zod issues }
    CreateDemoStore:
      type: object
      additionalProperties: false
      required: [external_ref, profile, items]
      properties:
        external_ref: { type: string, pattern: "^[a-z0-9][a-z0-9-]{2,79}$" }
        profile:
          type: object
          additionalProperties: false
          required: [name]
          properties:
            name: { type: string, maxLength: 113 }
            category:
              type: string
              enum: [home_bakery, home_kitchen, cloud_kitchen, cafe, sweets, catering, street_food, general, jewellery_accessories, clothing, wellness, crafts_decor, kirana]
              default: general
            area: { type: string, maxLength: 120 }
            tagline: { type: string, minLength: 2, maxLength: 120, description: One line; whitespace is collapsed }
            theme: { type: string, enum: [orange, green, amber, red, blue, purple] }
            instagram: { type: string, maxLength: 120 }
            display_phone: { type: string, pattern: "^\\+?(91)?[6-9]\\d{9}$" }
            languages:
              type: array
              minItems: 1
              items: { type: string, enum: [en, hi, te, kn, ta] }
              default: [en]
            fulfilment: { type: string, enum: [pickup, delivery, both], default: pickup }
            delivery_fee_paise: { type: integer, minimum: 0, maximum: 100000, default: 0 }
        items:
          type: array
          minItems: 1
          maxItems: 100
          items:
            type: object
            additionalProperties: false
            required: [name, price_paise]
            properties:
              name: { type: string, maxLength: 80, description: Unique, case-insensitive }
              unit: { type: string, pattern: "^[a-zA-Z][a-zA-Z0-9 .]{0,15}$" }
              price_paise: { type: integer, minimum: 1, maximum: 10000000 }
              category: { type: string, maxLength: 40 }
              description: { type: string, maxLength: 200 }
        sample_orders:
          type: array
          maxItems: 50
          default: []
          items:
            type: object
            additionalProperties: false
            required: [customer_name, customer_phone, lines]
            properties:
              customer_name: { type: string, maxLength: 60 }
              customer_phone: { type: string, pattern: "^\\+?9199999\\d{5}$" }
              lines:
                type: array
                minItems: 1
                maxItems: 20
                items:
                  type: object
                  additionalProperties: false
                  required: [item, qty]
                  properties:
                    item: { type: string, description: Name of one of `items` }
                    qty: { type: integer, minimum: 1, maximum: 99 }
              event_date: { type: string, format: date-time, description: With offset }
              advance_paid_paise: { type: integer, minimum: 0, default: 0, description: "≤ order total" }
              status: { type: string, enum: [placed, confirmed, delivered, cancelled], default: placed }
    DemoStoreCreated:
      type: object
      required: [store_id, slug, public_url, owner_login_hint, created]
      properties:
        store_id: { type: string }
        slug: { type: string, examples: [prankie-s-bakery-001x] }
        public_url: { type: string, format: uri }
        owner_login_hint: { type: "null" }
        created: { type: boolean }
security: [{ internalKey: [] }]
paths:
  /api/internal/demo-stores:
    post:
      summary: Create a demo store (idempotent on external_ref)
      requestBody:
        required: true
        content: { application/json: { schema: { $ref: "#/components/schemas/CreateDemoStore" } } }
      responses:
        "201": { description: Created, content: { application/json: { schema: { $ref: "#/components/schemas/DemoStoreCreated" } } } }
        "200": { description: Already existed (created=false), content: { application/json: { schema: { $ref: "#/components/schemas/DemoStoreCreated" } } } }
        "400": { description: Validation failed or payment details present, content: { application/json: { schema: { $ref: "#/components/schemas/Error" } } } }
        "401": { description: Missing or wrong key }
        "429": { description: More than 20 creates in 24 h for this key }
        "503": { description: DEMO_OWNER_EMAIL not configured }
  /api/internal/demo-stores/{external_ref}:
    parameters: [{ name: external_ref, in: path, required: true, schema: { type: string } }]
    get:
      summary: Store summary and public URL
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                type: object
                properties:
                  data:
                    type: object
                    properties:
                      store_id: { type: string }
                      external_ref: { type: string }
                      slug: { type: string }
                      name: { type: string }
                      public_url: { type: string, format: uri }
                      is_demo: { type: boolean, description: false once claimed }
                      created_at: { type: string, format: date-time }
                      item_count: { type: integer }
                      sample_order_count: { type: integer }
                      pending_handover:
                        oneOf:
                          - { type: "null" }
                          - { type: object, properties: { expires_at: { type: string, format: date-time } } }
        "401": { description: Missing or wrong key }
        "404": { description: Unknown external_ref }
    delete:
      summary: Delete a demo store with its items, orders, receipts and payments
      responses:
        "200": { description: Deleted, content: { application/json: { schema: { type: object, properties: { success: { const: true } } } } } }
        "401": { description: Missing or wrong key }
        "404": { description: Unknown external_ref }
        "409": { description: Store has been claimed (is_demo=false); not deleted }
  /api/internal/demo-stores/{external_ref}/handover:
    parameters: [{ name: external_ref, in: path, required: true, schema: { type: string } }]
    post:
      summary: Create a one-time claim link (7 days). Sends nothing, creates no account.
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              additionalProperties: false
              required: [owner_email]
              properties: { owner_email: { type: string, format: email } }
      responses:
        "201":
          description: Invite created; earlier unused links for this store are void
          content:
            application/json:
              schema:
                type: object
                properties:
                  data:
                    type: object
                    properties:
                      claim_url: { type: string, format: uri, examples: ["https://<app-host>/claim/<token>"] }
                      expires_at: { type: string, format: date-time }
        "400": { description: Invalid email }
        "401": { description: Missing or wrong key }
        "404": { description: Unknown external_ref }
        "409": { description: Already claimed }
```

## Sample: Prankie's Bakery with the full menu and 8 orders

```bash
curl -sS -X POST "$APP_URL/api/internal/demo-stores" \
  -H "content-type: application/json" \
  -H "x-internal-api-key: $INTERNAL_API_KEY" \
  --data-binary @- <<'JSON'
{
  "external_ref": "prankies-bakery-kondapur",
  "profile": {
    "name": "Prankie's Bakery",
    "category": "home_bakery",
    "area": "Kondapur, Hyderabad",
    "instagram": "@prankiesbakery",
    "display_phone": "+917396637770",
    "languages": ["en", "hi", "te"]
  },
  "items": [
    { "name": "Chocolate Truffle Cake", "unit": "kg", "price_paise": 120000, "category": "Cakes" },
    { "name": "Red Velvet Cake", "unit": "kg", "price_paise": 140000, "category": "Cakes" },
    { "name": "Black Forest Cake", "unit": "kg", "price_paise": 110000, "category": "Cakes" },
    { "name": "Pineapple Cake", "unit": "kg", "price_paise": 90000, "category": "Cakes" },
    { "name": "Blueberry Cheesecake", "unit": "kg", "price_paise": 180000, "category": "Cakes" },
    { "name": "Custom Theme Cake", "unit": "kg", "price_paise": 180000, "category": "Cakes" },
    { "name": "Bento Cake", "unit": "piece", "price_paise": 55000, "category": "Small cakes" },
    { "name": "Jar Cake", "unit": "piece", "price_paise": 18000, "category": "Small cakes" },
    { "name": "Cupcakes", "unit": "box of 6", "price_paise": 42000, "category": "Small cakes" },
    { "name": "Fudge Brownies", "unit": "box of 6", "price_paise": 48000, "category": "Bakes" },
    { "name": "Choco Chip Cookies", "unit": "box of 12", "price_paise": 36000, "category": "Bakes" },
    { "name": "Banana Walnut Tea Cake", "unit": "piece", "price_paise": 32000, "category": "Bakes" }
  ],
  "sample_orders": [
    { "customer_name": "Ananya", "customer_phone": "919999900001",
      "lines": [{ "item": "Chocolate Truffle Cake", "qty": 2 }],
      "event_date": "2026-10-18T18:00:00+05:30", "advance_paid_paise": 100000, "status": "confirmed" },
    { "customer_name": "Rohit", "customer_phone": "919999900002",
      "lines": [{ "item": "Bento Cake", "qty": 1 }, { "item": "Cupcakes", "qty": 1 }],
      "event_date": "2026-10-17T16:00:00+05:30", "advance_paid_paise": 97000, "status": "confirmed" },
    { "customer_name": "Meera", "customer_phone": "919999900003",
      "lines": [{ "item": "Custom Theme Cake", "qty": 3 }],
      "event_date": "2026-10-24T19:00:00+05:30", "advance_paid_paise": 200000, "status": "confirmed" },
    { "customer_name": "Kabir", "customer_phone": "919999900004",
      "lines": [{ "item": "Fudge Brownies", "qty": 2 }, { "item": "Choco Chip Cookies", "qty": 1 }],
      "status": "placed" },
    { "customer_name": "Sana", "customer_phone": "919999900005",
      "lines": [{ "item": "Red Velvet Cake", "qty": 1 }],
      "event_date": "2026-10-20T20:00:00+05:30", "status": "placed" },
    { "customer_name": "Arjun", "customer_phone": "919999900006",
      "lines": [{ "item": "Blueberry Cheesecake", "qty": 1 }, { "item": "Jar Cake", "qty": 4 }],
      "event_date": "2026-10-13T17:00:00+05:30", "advance_paid_paise": 252000, "status": "delivered" },
    { "customer_name": "Divya", "customer_phone": "919999900007",
      "lines": [{ "item": "Banana Walnut Tea Cake", "qty": 2 }],
      "advance_paid_paise": 64000, "status": "confirmed" },
    { "customer_name": "Farah", "customer_phone": "919999900008",
      "lines": [{ "item": "Pineapple Cake", "qty": 1 }],
      "event_date": "2026-10-16T18:30:00+05:30", "status": "cancelled" }
  ]
}
JSON
```

Then:

```bash
curl -sS "$APP_URL/api/internal/demo-stores/prankies-bakery-kondapur" -H "x-internal-api-key: $INTERNAL_API_KEY"
curl -sS -X POST "$APP_URL/api/internal/demo-stores/prankies-bakery-kondapur/handover" \
  -H "content-type: application/json" -H "x-internal-api-key: $INTERNAL_API_KEY" \
  -d '{"owner_email":"owner@example.com"}'
curl -sS -X DELETE "$APP_URL/api/internal/demo-stores/prankies-bakery-kondapur" -H "x-internal-api-key: $INTERNAL_API_KEY"
```

## Schema change (run before merging)

No migration files in this repo: `npx prisma db push` against Neon (direct URL),
or this SQL (`prisma migrate diff` output, main → this branch):

```sql
-- AlterTable
ALTER TABLE "vendors" ADD COLUMN     "demoExternalRef" TEXT,
ADD COLUMN     "isDemo" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "menu_items" ADD COLUMN     "unit" TEXT;

-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "advancePaidPaise" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "fulfilAt" TIMESTAMP(3),
ADD COLUMN     "isSample" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "demo_handovers" (
    "id" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "demo_handovers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "demo_audit_logs" (
    "id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "externalRef" TEXT NOT NULL,
    "vendorId" TEXT,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "demo_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "demo_handovers_tokenHash_key" ON "demo_handovers"("tokenHash");

-- CreateIndex
CREATE INDEX "demo_handovers_vendorId_idx" ON "demo_handovers"("vendorId");

-- CreateIndex
CREATE INDEX "demo_audit_logs_action_createdAt_idx" ON "demo_audit_logs"("action", "createdAt");

-- CreateIndex
CREATE INDEX "demo_audit_logs_externalRef_idx" ON "demo_audit_logs"("externalRef");

-- CreateIndex
CREATE UNIQUE INDEX "vendors_demoExternalRef_key" ON "vendors"("demoExternalRef");

-- AddForeignKey
ALTER TABLE "demo_handovers" ADD CONSTRAINT "demo_handovers_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
```

## Schema change: store types (run before merging)

`npx prisma db push`, or:

```sql
ALTER TYPE "StallType" ADD VALUE IF NOT EXISTS 'HOME_BAKERY';
ALTER TYPE "StallType" ADD VALUE IF NOT EXISTS 'HOME_KITCHEN';
ALTER TYPE "StallType" ADD VALUE IF NOT EXISTS 'CLOUD_KITCHEN';
ALTER TYPE "StallType" ADD VALUE IF NOT EXISTS 'CAFE';
ALTER TYPE "StallType" ADD VALUE IF NOT EXISTS 'SWEETS';
ALTER TYPE "StallType" ADD VALUE IF NOT EXISTS 'CATERING';
```

Existing vendors keep their type. Sign-up and onboarding offer the new ones.

## Admin GUI (outreach team)

Signed-in platform admins can do everything above without the API key:

| Page | Who | What |
| --- | --- | --- |
| `/admin/demo-stores` | SALES (own stores, no "Delete"), ADMIN, SUPER_ADMIN | Pipeline; per demo store "Hand over to the seller" (claim link) and "Delete" |
| `/admin/earnings` | SALES (own), SUPER_ADMIN (everyone) | Revenue share by month and store (`lib/sales-earnings.ts`). A report; it records no payouts |
| `/admin/demo-stores/new` | SALES, ADMIN, SUPER_ADMIN | Build a store from a form (8 sample orders generated from the dishes, `lib/demo-store-form.ts`) or a pasted payload |
| `/admin/admins` | SUPER_ADMIN | Invite admins and sales interns by one-time link, void invites, remove them |
| `/admin-invite/[token]` | public | Invitee creates their account (own password), or signs in and accepts if the email already has one |

- Routes: `POST /api/admin/demo-stores`, `DELETE /api/admin/demo-stores/{ref}`,
  `POST /api/admin/demo-stores/{ref}/handover` (ADMIN); `POST /api/admin/admins/invites`,
  `DELETE /api/admin/admins/invites/{id}`, `DELETE /api/admin/admins/{userId}` (SUPER_ADMIN);
  `POST /api/admin-invite` and `/api/admin-invite/accept` (public / signed in). Same body and rules as the
  internal API; anyone below the role gets 404. Wrapper: `lib/admin-api.ts`.
- Audit rows record `actor = "admin:<User.id>"`, so the 20 creates a day are counted per admin.
- **Claim email:** `POST /api/admin/demo-stores/{ref}/handover` also emails the claim link to the address
  it was made for (`sendDemoClaimEmail`, AgentMail) and answers `emailed`. A failed send doesn't fail the
  request; the panel tells the admin to pass the link on. A bounce is not reported back: it reaches the AgentMail
  inbox. `/api/internal/**` still sends nothing.
- **WhatsApp outreach** (`lib/outreach-message.ts`, `components/admin/OutreachWhatsApp.tsx`): after a build,
  on each unclaimed pipeline row, and next to a fresh claim link, the admin gets an editable message (owner's
  first name, their own name, store name and link, or the claim link and its expiry) and a wa.me button to
  the seller's saved business number. It opens the admin's own WhatsApp; nothing is sent from our side, and
  the owner's name typed on `/new` is not saved.
- An ADMIN sees `/admin/demo-stores` and `/admin/metrics` only. `/home` sends an admin with no store of
  their own to `/admin/demo-stores`.
- **SALES (sales interns, `lib/sales-scope.ts`):** ranks below ADMIN, so every ADMIN route and page stays 404.
  They reach only the stores whose audit "create" row names them; someone else's store is 404, and building
  on a ref someone else holds is 409 `lead_taken`. Only a SUPER_ADMIN's outreach message says "founder".
  The lead lock is per `external_ref`: the same seller under a different ref is not caught.
- Admin invites (`lib/admin-invites.ts`): 192-bit token, SHA-256 stored, 7 days, one use, a new invite
  voids the previous one for that email. Nothing is sent. Redeeming never demotes a SUPER_ADMIN, and a
  link sent to another email answers like a dead link. Removing sets ADMIN → USER; never a SUPER_ADMIN
  or yourself.

## Schema change: admin invites (run before merging)

`npx prisma db push`, or:

```sql
CREATE TABLE "admin_invites" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "invitedById" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_invites_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "admin_invites_tokenHash_key" ON "admin_invites"("tokenHash");
CREATE INDEX "admin_invites_email_idx" ON "admin_invites"("email");
```

## Store-builder demo stores: claim

Store-builder demo stores (`isDemo` and `demoExpiresAt` set) lapse after
`DEMO_STORE_TTL_DAYS` unless the real merchant claims them. Outreach demo stores
(`demoExpiresAt` null) are untouched: they keep the email claim link above, and
this flow answers 404 for them. A signed-in account alone is not enough: the
claimant first proves they run the business. Rules in `lib/demo-claim-verify.ts`
(pure), database side in `lib/demo-claim-verify-server.ts`, sender in
`lib/demo-claim-sender.ts`; rows in `DemoClaimVerification`.

The storefront's demo banner on such a store links "Is this your business? Claim it"
to `/claim-store/<slug>` (a signed-in section; signed out → sign-in, then back).
Every demo store's payment chip reads "Ordering is off (demo)".

| Method | How | Limits |
| --- | --- | --- |
| `whatsapp_otp` | A 6-digit code goes to the store's saved WhatsApp number (`VendorSettings.whatsappNumber`, an Indian mobile in E.164) through Gupshup's template API; the claimant types it in | 10 min, 5 tries, single use |
| `instagram_code` | The claimant is shown a code (`AWZ-7K3QXP`, once) to DM from the store's Instagram account (`VendorSettings.instagramHandle`) to ours (`DEMO_CLAIM_INSTAGRAM_HANDLE`). A platform ADMIN who received it enters the code on `/admin/demo-claims` and ticks that it came from that handle. We never read Instagram | 48 h, 5 wrong admin entries |

- A method is offered only when it can work: WhatsApp needs the number and all of
  `GUPSHUP_API_KEY`, `GUPSHUP_APP_NAME`, `GUPSHUP_SOURCE_NUMBER`, `DEMO_CLAIM_OTP_TEMPLATE`
  (the approved template's id; its one parameter `{{1}}` is the code). Instagram needs
  the store's handle and `DEMO_CLAIM_INSTAGRAM_HANDLE`. Otherwise the page says why.
- Codes are stored only as HMAC-SHA256 (key `AUTH_SECRET`) over method, store,
  claimant and code, so a verification is bound to one claimant and one store. Each
  try is counted with a conditional increment before the compare.
- Once verified, the claimant has 72 h to press "Claim my store"
  (`POST /api/claim-store/<slug>/complete`). In one transaction the verification is
  burned (`usedAt`, conditional `updateMany`), every other open verification for the
  store is closed, and `claimVerifiedDemoStore` (`lib/demo-store.ts`) runs the same
  `transferDemoStore` as a claim link (claimant OWNER, demo account out, `isDemo`
  false, `upiId` null, trial starts, setup restarts, samples archived), then sets
  `demoExpiresAt` null. Nothing switches payments on. A lapsed store can't be claimed.
- Limits: 5 codes per store per hour and 10 per account per day (counted from the
  table, fails closed), plus per-IP and per-account limiters on the routes.
- `DemoAuditLog`: `claim_verify_started`, `claim_verify_locked`, `claim_verified`,
  then the transfer's `claim`; actor `claim:<User.id>` or `admin:<User.id>`; payload
  `{ method }` only, never a phone, code or handle. Logs carry a phone's last 4 at most.

Routes (all JSON, `force-dynamic`, Node):

| Route | Who | What |
| --- | --- | --- |
| `GET /api/claim-store/{slug}` | signed in | Methods on offer, the caller's latest verification |
| `POST /api/claim-store/{slug}/start` `{ method }` | signed in | Start; Instagram returns the code once (201) |
| `POST /api/claim-store/{slug}/verify` `{ code }` | signed in | Check the WhatsApp code (400 wrong, 410 locked/expired) |
| `POST /api/claim-store/{slug}/complete` | signed in + verified | Take the store (403 `not_verified`); sets `awz_vendor` |
| `GET /api/admin/demo-claims` | ADMIN+ (404 below) | Pending Instagram checks |
| `POST /api/admin/demo-claims/{id}/confirm` `{ code, fromStoreAccount: true }` | ADMIN+ (404 below, SALES too) | Confirm the DM's code |

DB test: `lib/__tests__/demo-claim-verify.db.test.ts` (a fake sender captures the code; nothing is sent).
