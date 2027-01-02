# Affiliate program ("AwaazDo Partners"): proposal

Status: phase 1 built (2026-12-02): `/go/<code>`, sign-up attribution, `/admin/affiliates` with manual payouts.
Phase 2 started (2026-12-17): the `/partner` dashboard and its sign-in links (rule 10 in `lib/affiliate.ts`).
`/partner-terms` built (2026-12-29): versioned terms, acceptance record, emailed copy, `/partner/statement` (rule 11);
accepting stays off until `PARTNER_TERMS_ACCEPTING=1`, after legal and tax review of the text in `lib/partner-terms.ts`.
Welcome email with the sign-in link built (2026-12-30): sent to the partner's saved email after a confirm (rule 13).
Ending a partnership built (2026-12-30): final `AffiliateEnding` record with a balance snapshot and a final statement email (rule 12).
Payout details built (2027-01-02, rule 14, `lib/partner-payout-details.ts`): the partner enters a UPI ID or bank account
and optionally PAN + GSTIN on `/partner`, encrypted with `PARTNER_DETAILS_ENCRYPTION_KEY`, masked everywhere but a recorded admin
reveal. TDS is still typed by hand: a suggested TDS amount and a per-financial-year CSV for the CA wait on the CA's answer on
section, rate and threshold under the Income-tax Act, 2025.

Still open in phase 2: the public application form on `/partners`, voiding a store brought in breach of the conduct rules, a partner-initiated "end" button.
Rules live in the header of `lib/affiliate.ts`. Phase 3 not started. Decisions still open are listed at the end.

**What phase 1 changed from this proposal:**

- **The share and duration are configurable per partner** (on `/admin/affiliates`): any share up to 50% (two
  decimals) and 1 to 60 months, or "for as long as the store pays". 20% for 12 months is only the form's default.
  Each store keeps the terms its partner had when it signed up.
- **No PAN or bank details stored yet.** For a pilot of a few partners they stay off the platform; partners enter
  them themselves in phase 2. So no `panEncrypted` / `payoutEncrypted` / `termsVersion` columns and no `userId`.
- `Affiliate.stoppedAt` replaces the `ACTIVE | PAUSED | ENDED` status: set = no new sign-ups, resumable; stores
  already brought keep earning either way.
- A payout recorded by mistake can be deleted. No year-end CSV yet.

## The gap

We have two ways for someone else to bring us sellers, and neither fits the people who reach the most sellers:

| Program | Who | Reward | Attribution | Code |
| --- | --- | --- | --- | --- |
| Refer a seller | A store owner | Free Starter months, never cash | `/sign-up?ref=<slug>` | `lib/referral.ts`, `docs/REFERRALS.md` |
| Sales interns | `SALES` users who build a demo store and sell it | 50% of charges ex-GST, 12 months | Demo audit log "create" row | `lib/sales-earnings.ts`, `/admin/earnings` |
| **Partners (this plan)** | People who don't sell on AwaazDo but talk to many sellers | **Cash: 20% of charges ex-GST, 12 months** | **Partner link, at sign-up** | new |

`docs/REFERRALS.md` already lists this as "not built": a partner tier with cash payouts for people who bring many
stores. Free months mean nothing to someone without a store, and the TDS / GST / payout work that wasn't worth it
for one referral per seller is worth it for a partner who brings ten.

## Who the partners are

In order of how well they fit the ICP (home sellers on Instagram and WhatsApp):

1. **Housing society and RWA WhatsApp group admins.** They run the groups home kitchens sell in. Pairs with the
   community pages (`/c/<slug>`): a partner can be the person who gets a society's sellers on to one page.
2. **Home-business creators on Instagram**: food bloggers, "how I started my home bakery" accounts, Reels creators.
   They can share our pain-point Reels (`/v/<id>`) with their link.
3. **People sellers already pay for advice**: cloud-kitchen and FSSAI consultants, CAs who file for home businesses,
   baking and craft class teachers.
4. **Suppliers**: packaging, ingredients, jewellery findings, label printers. They see every new home seller first.

Not partners: coupon and cashback sites, and anyone buying ads on our brand name.

## How it works

### For the partner

1. We invite them (pilot), later they apply. They accept the partner terms and give a payout UPI ID or bank account,
   and a PAN.
2. They get a link, `awaazdo.store/go/<code>`, which opens the landing page, and one per Reel
   (`/go/<code>?to=/v/<id>`) to share with a short explainer.
3. A seller who opens the link and signs up within 30 days is theirs. The seller gets the usual **30-day free
   trial** with no card needed (changed 2026-12-21; it was the store referral's 60 days).
4. Each time that store pays its subscription, the partner earns a share of what we keep after GST. A new partner
   starts at **10% for as long as the store pays** (changed 2026-12-21; it was 20% for 12 months); terms stay
   configurable per partner.
5. Earnings become payable 30 days after the charge (so a refund can still take them back). On the 5th of each month
   we pay every balance of ₹500 or more by UPI / IMPS. Smaller balances carry over.

### What a store is worth to a partner

Commission is on the ex-GST price, which is the list price (`PLAN_PRICES_PAISE`).

| Plan | Store pays (ex-GST) | Partner per charge | Partner over 12 months |
| --- | --- | --- | --- |
| Lite monthly | ₹599 | ₹119.80 | ₹1,437.60 |
| Starter monthly | ₹649 | ₹129.80 | ₹1,557.60 |
| Pro monthly | ₹1,149 | ₹229.80 | ₹2,757.60 |
| Starter yearly | ₹6,490 | ₹1,298 (once) | ₹1,298 |

Compare: an intern earns ₹3,894 over 12 months on a monthly Starter store, but builds the demo and does the selling.
A partner only sends the link, so 20% is in line with what SaaS affiliate programs pay and leaves us 80%.

### Rules

- **One source per store, set once at sign-up, never changed.** A store claimed from a demo belongs to the intern who
  built it and is never a partner's. If the browser has both a partner link and a store's `?ref=` link, the one opened
  last wins, so we never pay twice for one store. The stored `?ref=` code already keeps `expiresAt` with a fixed
  30-day TTL (`components/auth/referral-code-store.ts`), so its open time is known; the partner cookie keeps its own.
- **Paid on money in only.** Sign-ups earn nothing; only `subscription.charged` amounts above ₹0 count. A charge that
  is refunded (including a referral free-month refund) earns nothing, and a refund after payout is taken off the next
  payout.
- **No self-referral.** No attribution when the new account's email or phone matches the partner's, or when the
  partner is staff of that store (the same checks `lib/referral.ts` makes for store referrals).
- **The rate is fixed per store at sign-up.** A later change to a partner's rate applies to stores that sign up after
  it, never to stores they already brought.
- **Ending the partnership** stops new attributions. Stores already brought keep earning to the end of their 12 months
  unless the partner broke the terms.
- **Conduct** (in the partner terms): no paid search on "AwaazDo", no posting in groups they don't belong to, no
  posing as AwaazDo, no promises beyond what the FAQ (`lib/marketing-faq.ts`) says ships.

## Tax and compliance (confirm with the CA before launch)

This is the part that made us choose free months for store referrals. Points to settle, as I understand them:

- **TDS on commission.** Under the 1961 Act this was section 194H: 2% since 1 October 2024, only once a partner's
  commission passes ₹20,000 in a financial year (from 1 April 2025). The Income-tax Act, 2025 replaced the 1961 Act
  on 1 April 2026 and renumbered the sections, so the CA should give the current section, rate and threshold.
  Importantly, an **individual proprietor** was required to deduct only when the business's turnover in the previous
  year passed ₹1 crore. If that still holds, IntelliForge Digital Services may have no TDS to deduct yet. We collect
  PAN anyway, so turning TDS on later is a setting, not a scramble.
- **GST.** A partner under the ₹20 lakh threshold need not register, and we pay the commission without GST. A
  GST-registered partner invoices commission + 18%, which we claim back as input credit against our GSTIN. The CA
  should confirm that no reverse charge applies to commission from an unregistered person.
- **Records.** Each payout keeps the gross, TDS withheld, net, our transfer reference and date, for the period the CA
  advises (usually 8 years). A CSV per financial year for the CA.
- **Who can join**: residents of India with an Indian bank account or UPI ID, paid in INR. No foreign payouts.
- **Privacy.** PAN and bank details are personal data. Stored encrypted (the same scheme as vendors' Razorpay secrets, with a key of their own),
  shown as last 4 only, never logged. The Privacy page and a new Partner terms page say what we keep and why.

## What we build

### Data (one migration)

```prisma
model Affiliate {
  id               String    @id @default(cuid())
  code             String    @unique // /go/<code>; store-handle rules (lib/store-handle.ts)
  name             String
  email            String
  phone            String?
  userId           String?   @unique // set when they sign in to /partner (phase 2)
  status           AffiliateStatus @default(ACTIVE) // ACTIVE | PAUSED | ENDED
  rateBps          Int       @default(2000)
  months           Int       @default(12)
  panEncrypted     String?
  panLast4         String?
  payoutEncrypted  String?   // UPI ID or bank account + IFSC
  gstin            String?
  termsVersion     String?
  termsAcceptedAt  DateTime?
  createdById      String
  createdAt        DateTime  @default(now())
  endedAt          DateTime?
}

// One row per store a partner brought. Unique on the store: a store has one partner, ever.
model AffiliateReferral {
  vendorId     String   @id
  affiliateId  String
  rateBps      Int      // snapshot at sign-up
  months       Int      // snapshot at sign-up
  attributedAt DateTime @default(now())
}

model AffiliatePayout {
  id          String   @id @default(cuid())
  affiliateId String
  grossPaise  Int
  tdsPaise    Int      @default(0)
  netPaise    Int
  method      String   // "upi" | "imps"
  reference   String   // our own transfer's UTR, never a buyer's
  paidAt      DateTime
  paidById    String
  note        String?
}
```

Money in integer paise, rounding with `Math.floor`, as everywhere.

### Attribution

- `GET /go/<code>[?to=/path]` is a route handler that sets an `awz_via` cookie (code + time, 30 days) and redirects
  to `/` or the allowed `to` path. It **does not read the database**: the code is checked at sign-up. So a click
  never wakes Neon and the static landing page and its bundle (193.2 of 194 kB) are untouched. Disallowed in
  robots.txt, kept out of the sitemap.
- `POST /api/auth/register` reads the cookie, looks up an ACTIVE partner by code, applies the self-referral checks
  and the "last link wins" rule against `?ref=`, then writes `AffiliateReferral` (and the usual 30-day trial) in the
  registration transaction. An unknown or ended code is ignored silently, as `?ref=` is.
- **No click counting.** A click table would write on every visit, can be inflated by anyone, and would keep Neon
  awake. Partners see sign-ups and paying stores, which is what we pay on. If they want clicks, a UTM tag on the
  `to` path shows in Vercel Analytics.

### Earnings: derived on read, never stored

Generalise `lib/sales-earnings.ts` so `storeEarnings(charges, { rateBps, months })` serves both interns and partners
(interns pass 5000 / 12). The loader takes `SubscriptionEvent` charges for the partner's stores and nets out
`ReferralCredit` refunds, as the intern loader does. Then:

- **earned** = share of every charge inside the store's window
- **payable** = earned on charges at least 30 days old − Σ payouts (can go negative after a late refund; carried over)

No timers and no balance column: the 30-day hold is a comparison on read. Payouts are the only rows written, by a
person.

### Screens

- **`/admin/affiliates`** (SUPER_ADMIN): create a partner and their code, pause or end one, see each partner's stores
  (name, signed up, trial / paying / locked, earned), the month's payable list, **Record payout** (amount, TDS, our
  UTR), and the financial-year CSV for the CA.
- **`/partner`** (phase 2): the partner's own link and Reel links with copy and QR, their stores (store name and
  status only: never the owner's phone, email, orders or revenue), earned, payable, past payouts, and their payout
  details (last 4 only). A partner signs in with the existing account system; the onboarding gate must not push a
  partner with no store into creating one.
- **`/partner-terms`**: the agreement, versioned; accepting it records `termsVersion` and `termsAcceptedAt`.

### Tests

Pure: commission per plan, 12-month window, yearly charge, refund netting, 30-day hold, negative carry-over, "last
link wins", self-referral. E2E: `/go/<code>` sets the cookie without a DB read, sign-up through it records the
partner and a 30-day trial, a demo-claimed store never attributes, `/admin/affiliates` refuses non-SUPER_ADMIN
(`e2e/api-auth-sweep`), and a partner can't see another partner's stores (404).

## Phases

| Phase | What | Size |
| --- | --- | --- |
| 0. Decide (no code) | Rate and terms below; CA answers on TDS and GST; partner terms drafted; 5 pilot partners named | This week |
| 1. Pilot | Migration, `/go/<code>`, register attribution, shared earnings math, `/admin/affiliates` with manual payouts. We send each partner a monthly statement by WhatsApp. | 1 PR |
| 2. Self-serve | `/partner` dashboard, link and Reel kit, `/partner-terms`, public application form on `/partners` | 1–2 PRs |
| 3. Scale (only when needed) | RazorpayX payouts instead of manual transfers, TDS certificates, a higher tier (say 25% after 10 paying stores) | When payouts pass ~30 a month |

Pilot for 90 days with 5–10 partners. Keep going if partners bring at least 10 paying stores in that time; stop or
change the offer if they bring sign-ups that don't pay.

## Decisions needed

1. **Rate.** Decided 2026-12-21: 10% for as long as the store pays. Was recommended: 20% for 12 months. Alternatives: 25% for 12 months (easier to recruit, ₹1,947 per Starter
   store), or 15% for as long as the store pays (better for partners who stay, open-ended for us).
2. **Seller perk.** Decided 2026-12-21: none beyond the usual 30-day trial. Was recommended: the same 60-day trial
   as a store referral. Alternative: none (simpler, but the
   partner has nothing to offer).
3. **Pilot partners.** Who are the first five? A society admin in North Bengaluru and one Hyderabad creator would
   test the two strongest channels.
4. **Interns.** Keep them separate (recommended for now: different attribution, 50% rate), sharing only the earnings
   math. Folding them in as a "partner who builds demos" can come later.
5. **Sellers who want cash.** Should a store owner be able to become a partner and earn cash instead of free months?
   Recommended: yes, but as a partner with their own `/go/` code, never both for one referred store.
