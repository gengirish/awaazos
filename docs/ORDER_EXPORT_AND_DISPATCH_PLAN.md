# Order export, prep sheet by day, dispatch list

Status: step 1 (prep sheet by day) live, PR #294, 2026-12-04. Step 2 (export) built on `feat/order-export`, 2026-12-04,
with default columns until her sheet arrives; decisions 1 and 3 taken (see below).

A seller asked for three things:

1. **Order export to Excel / CSV.** She asked for it directly. We wait for her sample sheet and match her columns
   exactly; we don't guess.
2. **Prep sheet for a dispatch date.** Totals per product for a chosen day ("Sourdough × 10, Brownies × 24"), so she
   knows what to bake.
3. **Dispatch list / packing slips.** For each product, which customers get it, with name, phone, address and quantity:
   "who do I send the 10 breads to".

## What already exists

- `/drops/[id]/prep` (`app/(vendor)/drops/[id]/prep/page.tsx`) is a printable sheet for **one pre-order**: (1) cook list
  per item with sizes and free gifts (`prepFromOrders`), (2) packing list per order, (3) delivery / pickup list with full
  name, phone, address, cash to collect and "Copy for rider" (`HandoverTable`). CASHIER, no plan gate.
- It does not cover **menu orders** (`dropId` null, date in `Transaction.fulfilAt` from slots), or **several pre-orders
  handed over on the same day**, and it has no **product → customers** view.
- `GET /api/transactions/export` (`components/transactions/TransactionsTable.tsx`) is a bill-level CSV of every
  transaction by date placed, with fixed columns that existing spreadsheets read by position, phone **last 4 only**, no
  address, no items. STARTER+ (`PLAN_LIMITS.csvExport`), and a locked store can always export.

So items 2 and 3 are mostly a new grouping over data the board already loads (`boardOrderSelect`, `toBoardOrder`). Item 1
is a new export, and it runs into a hard rule (see decision 1).

## Order of work

Items 2 and 3 don't depend on her sheet, so they ship first. The export waits for the sheet.

| Step | What | Blocked on |
| --- | --- | --- |
| 0 | Ask her for the sample sheet and the questions below | — |
| 1 (PR) | Prep sheet by day: totals, who gets what, packing slips, handover list | — |
| 2 (PR) | Order export matching her sheet | Her sample sheet + decision 1 |

No schema change in either step, so no migration.

## Step 0: what to ask her

Along with the sample sheet (a real file, with a few rows filled in is best):

- One row per **order** or one row per **item line** (10 rows for an order with 10 products)?
- Does she open it in **Excel** or **Google Sheets**? Does the sheet use several tabs, bold headers, set column widths
  or formulas? (Decides CSV vs .xlsx.)
- Which orders: only the ones to send out, or cancelled and unpaid ones too, with a status column?
- By **dispatch date** or by **date ordered**? One day at a time, or a week?
- Any columns she fills in by hand afterwards (e.g. "Packed ✓", courier ref)? We keep those as empty columns in place.
- Date and money format as she types them (e.g. `06/12/2026`, `1149` vs `₹1,149.00`).

## The dispatch date (shared by steps 1 and 2)

New pure module `lib/dispatch-day.ts` (client-safe, rules in its header). An order's dispatch day is an IST calendar day:

| Order | Dispatch day |
| --- | --- |
| Pre-order (`dropId` set) | IST day of `drop.fulfilmentStartsAt` (a window past midnight counts on the day it starts) |
| Menu order with a slot (`fulfilAt` set) | IST day of `fulfilAt` |
| Menu order, no time chosen (`fulfilAt` null, "as soon as ready") | IST day it was placed (decision 2) |
| Counter sale (`source` ≠ STOREFRONT) | Not included: it's handed over on the spot |

**Which orders count:** `ordersToPack` (holding stock, not cancelled), the same rule as the per-drop prep sheet and the
board's "To cook". So the day's totals for a single pre-order match its own prep sheet. An unpaid UPI order counts while
its 15-minute hold or a payment claim keeps it; a lapsed one drops out, with no write and no timer. Unpaid orders keep the
existing "Collect ₹X cash" / "UPI not paid" marks on the handover list. Sample orders (`archivedAt`) are excluded.

Day keys use the existing IST helpers (`lib/billing-period.ts`), with the range `[day 00:00 IST, next day 00:00 IST)`.

## Step 1: prep sheet by day

### Server

`lib/dispatch-day-server.ts` → `loadDispatchDay(vendorId, dayKey)`:

```ts
prisma.transaction.findMany({
  where: {
    vendorId, source: "STOREFRONT", archivedAt: null,
    OR: [
      { drop: { status: { not: "DRAFT" }, fulfilmentStartsAt: { gte: start, lt: end } } },
      { dropId: null, fulfilAt: { gte: start, lt: end } },
      { dropId: null, fulfilAt: null, createdAt: { gte: start, lt: end } },
    ],
  },
  select: { ...boardOrderSelect /* + line menuItemId, variantId; drop title */ },
})
```

Mapped through `toBoardOrder`, so `holdsStock`, `displayState` and the money fields are the board's own. Product names and
order come from one `menuItem.findMany` over the day's `menuItemId`s (`category`, `sortOrder`, name, size labels), so the
sheet lists products in the store's menu order (category A–Z, then `sortOrder`, as on `/menu`). The `[vendorId, createdAt]`
index covers the per-vendor scan at today's volumes. Capped at 500 orders, with a note on the page if ever reached.

### Pure helpers (`lib/dispatch-day.ts`, tested)

- `dispatchDayKey(order, drop)`: the table above.
- `dayTotals(orders, menu)`: units per product, keyed `menuItemId` (+ `variantId` for sizes, shown "M 3 · L 2" as on the
  prep sheet). Gifts count and show "2 free", as `prepFromOrders` does. A line whose item was deleted (`menuItemId` null)
  groups by its snapshot name under "Other items". The same product in a pre-order and as a menu order adds up to one row:
  this is what the per-drop sheet can't do.
- `whoGetsWhat(orders, menu)`: for each product row, the orders that include it: customer name, phone, Pickup / Delivery,
  locality + address, quantity (by size), bill number, what's due. One line per order, not merged by phone (two bills
  are packed as two parcels). Sorted pickups first, then deliveries by locality, so a rider's area reads together.

### Page

`/orders/prep?date=YYYY-MM-DD` (`app/(vendor)/orders/prep/page.tsx`; under `/orders` so it stays behind sign-in and Help can link it). A printable sheet, a sibling of `/drops/[id]/prep`, **not an orders
board** (the "one orders board" rule stands: it has no actions except "Copy for rider"). CASHIER, like the per-drop sheet,
which already shows full phone and address. No plan gate and no `requireActiveBilling` (it's a read). Read on render, no
polling.

- Header: "Prep sheet · Sat, 06/12/2026" (`storeVocabulary().prepSheet`: "Packing list" for goods stores), the date picker
  (Today · Tomorrow · native date input in a GET form, 44 px targets), order count, the sources it covers ("Saturday
  bakes + 3 menu orders"), Print. An "Orders can still change" note while any included pre-order is still taking orders,
  or while menu orders are on and the day hasn't passed.
- **1. Totals** (bake list): product, quantity, sizes, free; total units.
- **2. Who gets what** (new): one block per product, "Sourdough × 10", then its customers. Print: each block stays on one
  page (`break-inside-avoid`).
- **3. Packing slips**: one card per order with checkboxes, as on the per-drop sheet.
- **4. Delivery / pickup list**: the existing `HandoverTable`, with "Copy for rider".

Refactor first, in the same PR: move `HandoverTable`, `DueCell`, the cook table and the packing card out of
`drops/[id]/prep/page.tsx` into `components/drops/prep/`, so both sheets render the same parts. The per-drop sheet also
gets section 2 ("Who gets what"), which costs nothing once the component exists.

### Entry points

- `/orders` "⋯" menu: "Prep sheet for a day" → `/orders/prep` (today; Previous / Next day links and a date picker on the page).
- `/drops` row "Print prep" stays per pre-order. The per-drop sheet links "All orders that day →" to `/orders/prep?date=`.
- `lib/help-guide.ts`: one entry. `drops-orders.mdc`: one paragraph and a pointer to this file (then
  `npm run sync:agent-rules`).

### Tests

- Vitest: day keys at IST edges (a pre-order starting 23:30 IST, a slot at 00:15 IST the next day, UTC dates across the
  boundary); totals with sizes, gifts, deleted items, cancelled and lapsed orders left out; the same product from a
  pre-order and a menu order adding up; who-gets-what sort order.
- E2E (`e2e/`): a store with one pre-order and one slotted menu order on the same day; `/orders/prep?date=` shows the summed
  total and both customers under the product; another day shows neither. Tenant isolation: vendor B's `/orders/prep` for the
  same date shows none of A's orders. Mobile sweep picks up the new page's tap targets.

## Step 2: order export (after her sheet arrives)

### Shape

- `lib/order-export.ts` (pure): `ORDER_EXPORT_COLUMNS`, an ordered list of `{ header, value(row) }` copied **exactly** from
  her sheet: header text, order, empty hand-filled columns. One row per order or per line, as her sheet does. A unit test
  asserts the header row equals her sample's header row character for character.
- `GET /api/storefront-orders/export?from=YYYY-MM-DD&to=YYYY-MM-DD` (dispatch days by default; `by=placed` if she wants
  date ordered). Rows come from the step 1 loader over the range, so the file and the prep sheet agree. `force-dynamic`,
  `nodejs`, `Cache-Control: private, no-store`, filename `<slug>-orders-<from>-<to>.csv` (no customer data in it).
- `/api/transactions/export` stays exactly as it is: other spreadsheets read its column positions.

### Format

- Default: **CSV for Excel**: UTF-8 with a BOM (without it Excel garbles ₹ and Hindi / Kannada names), CRLF line ends,
  quoted fields.
- **.xlsx** only if her sheet needs what CSV can't carry (several tabs, real date cells, column widths, bold header).
  Then `exceljs` in this route only (server-side, so no bundle cost; check `npm audit` first).
- Money: rupees from paise at the boundary via `paiseToRupees`, written as a plain number Excel can `SUM` (no ₹ sign, no
  grouping commas, unless her sheet has them). No `toFixed` (the `rg` check must stay empty).
- Dates: `DD/MM/YYYY` IST (`formatIstDate`), unless her sheet differs.
- **Formula injection:** buyer-typed cells (name, address, notes) that start with `=`, `+`, `-`, `@`, tab or CR get a
  leading `'`. A buyer named `=HYPERLINK(...)` must not run in her Excel. The existing export doesn't do this; fix it there
  too in the same PR (no column change).

### UI

- On the day sheet: "Download for Excel" (that day).
- `/orders` "⋯" menu: "Download orders" with a from / to range (default: this week's dispatch days).

### Tests

- Vitest: header row = sample; one fixture order → expected row(s); BOM and CRLF; injection prefix; paise → rupees.
- E2E: download as vendor A, check header and that a known bill is present; vendor B's download has none of A's rows;
  the API auth sweep (new route must 401 signed out).

## Decisions

Taken 2026-12-04 for step 2: **1 → (b)**, phone last 4 only and no address in the file (name and area are in; notes and
UPI reference are not). **3 → every plan**, no gate. **4 → CSV**. Her sheet hasn't arrived, so the columns are a default
set (`ORDER_EXPORT_COLUMNS` in `lib/order-export.ts`), one row per item line; matching her sheet is an edit there. The
`/orders` "⋯" menu has no download entry: `/orders` is at its bundle budget, so the range form sits on the day sheet,
which that menu already links.

1. **Full phone and address in the export file.** CLAUDE.md's PII rule says "CSV exports carry last-4 only". Her sheet
   will almost certainly want full phone and address (it's a dispatch sheet). Options:
   - (a) **Recommended:** a narrow exception for this export: storefront orders only, MANAGER and up, `no-store`, never
     logged, and the rule text in CLAUDE.md and `security-first.mdc` updated to name it. She already sees these details
     on the board and the printable prep sheet. This is her own customers' data, downloaded by her.
   - (b) Keep last-4 in the file. Full details stay on screen and print only. Likely fails her ask.
2. **Menu orders with no time chosen** (taken in step 1: the day placed): count them on the day they were placed (recommended: "as soon as ready" means
   today), or list them in a separate "No date chosen" block on every day's sheet.
3. **Plan gate on the export**: same as today's CSV (Starter and up, `PLAN_LIMITS.csvExport`; Lite has no export) or open
   to every plan. Check her plan first: if she's on Lite, the gate blocks the person who asked.
4. **CSV vs .xlsx**: decide on seeing the sheet (default CSV).

## Rules this keeps

No timers or polling (everything is derived on render or on download). Tenant scope `vendorId` on every query; the page
has no ids in the URL, only a date. Money in paise until the file boundary. IST dates. Store wording through
`storeVocabulary` ("Pre-order", never "drop", in copy). No buyer PII in logs or error bodies. 44 px targets.
