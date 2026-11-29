# Profit and loss plan

Status: phases 1–3 built on `feat/profit-loss` (2026-11-25); phase 4 not started. Replaces step 3 of `docs/COST_AND_PROFIT_PLAN.md`
(the stock and profit report), which becomes the goods-store detail table here.

## The question a seller asks

"This month I sold ₹42,000. How much of it did I actually keep?"

Today AwaazDo answers the first half only. `/analytics` shows sales; cost price is kept on every bill
line (`OrderItem.costInPaise`, #199) and stock purchases are recorded (`StockPurchase`, #200), but
nothing adds them up, and the money a seller spends on anything other than stock (packaging, gas,
the rider, Instagram boosts, her helper, our subscription) is not recorded anywhere. A home seller
works this out in a notebook or not at all.

The answer has to be one screen a seller trusts, on a phone, with no accounting words:

```
November 2026                        ₹ (rounded on screen, exact in CSV)
Money in from orders                 42,000
  Cost of what you sold             −18,400   (from item costs: 41 of 44 items have one)
  Running costs                      −7,350   (packaging, gas, delivery, ads, ...)
What you kept                        16,250   (39% of money in)

Not counted above: ₹1,180 tax collected (not yours), 3 items sold without a cost.
```

## What already exists

| Piece | Where | Good for |
| --- | --- | --- |
| Sales per bill, net of discount | `Transaction.subtotalPaise`, `discountPaise`, `totalPaise` | Money in |
| Which orders count | `billableTxnWhere()` (`lib/drops.ts`): not a sample; counter sales, and storefront orders only once PAID | Same rule as `DailySummary` and the plan cap |
| Tax and delivery fee per bill | `taxPaise`, `deliveryFeePaise` | Split out of money in |
| Cost of each line at the moment of sale | `OrderItem.costInPaise` (snapshot) | Cost of what you sold |
| Stock bought, with cost | `StockPurchase` | Cash spent on stock; value of stock left |
| What the seller paid us | `SubscriptionEvent.amountPaise` | One running cost, filled in for her |
| IST months and day ranges | `lib/billing-period.ts` | Periods |
| MANAGER-gated page with a date range | `/analytics` | Where it lives |

Missing: running costs (an expense record), a rule for kitchens (who buy ingredients in bulk, not
per dish), and the page.

## Decisions

1. **Profit is derived on read, never stored.** No summary table, no month-end job: the page queries
   bills and expenses for the chosen IST period on render, like `/analytics`. A repeating expense
   is expanded on read too (decision 6). Nothing touches Neon unless someone opens the page.
2. **Money in is what the buyer paid for the goods.** Per billable bill:
   `subtotal − discount`. Delivery fees collected are shown as their own line under money in
   (they offset the delivery running cost). Tax collected is **not** money in: it is shown in the
   "not counted" line, because it belongs to the government. Cancelled, refunded, unpaid pre-orders
   and samples are out, by `billableTxnWhere()`. An advance on an unpaid order is out until the
   order is paid, same as `DailySummary`.
3. **Two ways to count cost of goods, one per store, never both.** A setting,
   `VendorSettings.costMethod`:
   - `ITEM_COST` (default for goods stores): cost of what you sold = Σ `OrderItem.costInPaise × qty`
     over the period's billable lines, gift lines included (a gift costs money and earns none).
     Lines without a cost are left out and counted in the "not counted" line, never treated as 0.
     Stock purchases are **not** a running cost here: the stock becomes cost when it sells.
   - `SPEND` (default for kitchens): cost of what you sold = what she noted under the "Ingredients"
     expense category in the period. Item costs are ignored for profit (the menu card still shows
     a margin). A home chef knows her grocery bill, not the cost of one plate of biryani.
   Mixing them double-counts (a dress's cost and the money spent buying it), so the page uses
   exactly one. Switching is a setting, and the page says which one it used.
4. **Running costs are a short fixed list.** Seller-facing names, wording through the vocabulary:
   Ingredients / Stock bought, Packaging, Gas and electricity, Delivery, Ads and promotion, Rent,
   Helpers and wages, App and payment fees, Other. A fixed list keeps the page's breakdown readable
   and lets us compare stores later. A free-text note on each entry covers the rest.
5. **Our own subscription is filled in.** Each `subscription.charged` payment for the store shows as
   an "AwaazDo plan" line under App and payment fees, dated on the event, read-only. She does not
   type it, and it is honest about what we cost her.
6. **A repeating cost is one row, expanded on read.** Rent or a helper's monthly wage is one
   `Expense` with `repeatsMonthly`, counted once in every IST month from its start month until
   `endedOn` (or now). No timer creates next month's row. Stopping it sets `endedOn`.
7. **Who sees it.** Adding expenses and viewing the page: MANAGER and OWNER, the same gate as cost
   (`canSeeCost`) and `/analytics`. A cashier never sees cost, expenses or profit. Open question 2
   asks whether "what you kept" should be OWNER only.
8. **No billing gate on any of it.** Recording an expense is not a sale, an order or AI spend, so
   `requireActiveBilling` doesn't apply (CLAUDE.md, Billing). A locked store can still see what it
   earned. Plan gate: open question 3.
9. **Honest about gaps.** Every figure built on incomplete data says so on the same screen: items
   sold without a cost, a month with no expenses noted ("Add what you spent to see what you kept").
   A number we can't stand behind is never shown as if it were whole.
10. **Not accounting software.** No ledger, no GST return, no balance sheet, no depreciation. The CSV
    is something she hands her CA; we don't give tax advice in the product.

## Data model

One new table and one setting (migration run on Neon before merge):

```prisma
model Expense {
  id              String    @id @default(cuid())
  vendorId        String
  vendor          Vendor    @relation(fields: [vendorId], references: [id], onDelete: Cascade)
  amountPaise     Int
  category        String    @db.VarChar(20) // lib/expense.ts EXPENSE_CATEGORIES
  spentOn         DateTime  @db.Date        // IST calendar day
  note            String?   @db.VarChar(120)
  dropId          String?                   // optional: spent on this pre-order (phase 3)
  drop            Drop?     @relation(fields: [dropId], references: [id], onDelete: SetNull)
  repeatsMonthly  Boolean   @default(false)
  endedOn         DateTime? @db.Date
  createdByUserId String?
  createdAt       DateTime  @default(now())
  updatedAt       DateTime  @updatedAt

  @@index([vendorId, spentOn])
  @@map("expenses")
}

// VendorSettings
costMethod String @default("AUTO") @db.VarChar(10) // AUTO | ITEM_COST | SPEND; AUTO = by storeKind()
```

`category` is a string checked against a list in `lib/expense.ts`, not a Prisma enum, so adding a
category is not a migration. Amounts in, `rupeesToPaise` at the boundary; 1 paisa to ₹10,00,000.

## Phases

### Phase 1: profit from what we already record (no migration)

The page, built on bills only.

- `/analytics` gets two tabs, **Sales** (today's page) and **Profit**. Same range picker, but
  Profit offers this month / last month / pick a month / all time, IST months.
- Rules in a pure `lib/profit.ts` (money in, cost of goods, coverage, the "not counted" line);
  query in `lib/profit-server.ts`, one aggregate over billable `OrderItem` rows for the period plus
  one over `Transaction` for tax and delivery fees.
- Shows money in, cost of what you sold (item costs only in this phase) and **gross profit**, with
  coverage ("41 of 44 items sold had a cost").
- Goods stores with tracked stock also get the per-item table planned in step 3 of
  `docs/COST_AND_PROFIT_PLAN.md`: bought, sold, profit and left (with value at current cost), by item
  or size, with CSV.
- Kitchens with no item costs see one card instead of a ₹0 profit: "Note what you spend on
  ingredients (coming soon) or add a cost per plate to your dishes."
- Tests: unit for the arithmetic (discounts split per line, gift lines, missing costs, cancelled,
  refunded and sample orders out, tax out, delivery fee shown separately); one DB test.

This alone answers the question for House of Kaara and Pravarha, whose costs are per item.

### Phase 2: running costs and "what you kept"

- `Expense` table and `costMethod` setting (migration).
- `GET/POST /api/expenses`, `PATCH/DELETE /api/expenses/[id]` (MANAGER, compound `where`, 404
  across tenants; a case in `e2e/tenant-isolation.spec.ts`; joins the API auth sweep).
- **Add expense** on the Profit tab: amount first (numeric keypad), category chips, date (today),
  optional note, "Every month" switch. One screen, saves in one tap, works at 360 px with 44 px
  targets. The month's list below it, newest first, tap to edit or delete.
- Profit tab adds running costs by category and **what you kept** (net profit), with % of money in.
  `SPEND` stores take cost of goods from the Ingredients category instead of item costs.
- The AwaazDo plan line from `SubscriptionEvent` (decision 5).
- **Download for your CA**: one CSV per period: a summary block, then every expense, then sales by
  day. No buyer data in it.
- Settings → Online store or a small "How we count your costs" link on the tab for `costMethod`.
- In-app Help: a short Profit section in `lib/help-guide.ts`.

### Phase 3: per pre-order profit

The question a kitchen actually asks after a drop: "Was Sunday's biryani worth it?"

- An expense can be linked to a drop ("Spent on this pre-order" on the drop's page, pre-filled
  with Ingredients).
- Each past drop on `/drops` shows money in, what was spent on it and what she kept, once anything
  has been linked. Drop sales come from the drop's billable orders, the same rule as above.
- The Profit tab lists the month's drops by what they kept.
- Best earners: items ranked by profit, not sales, for `ITEM_COST` stores ("Kurti sets sell less
  than dupattas but earn you twice as much").

### Phase 4: fill in more by itself (each one only if sellers use phase 2)

- **Payment fees.** Razorpay's payment entity carries `fee` and `tax`. For orders paid through the
  vendor's own Razorpay, read them in the existing verify/webhook step and stamp them on the bill
  (`Transaction.gatewayFeePaise`); they show under App and payment fees. Needs a check that the
  vendor's key can read the fee on every account type (Connect sub-merchants included).
- **Voice expense:** "gas cylinder 1100" from the Add expense sheet, through the existing STT
  cascade and a small Claude parse against the category list (no menu, no PII; capped by the AI
  usage guard; `requireActiveBilling` applies here because it spends on AI).
- **Bill photo** on an expense, private Blob like payment proofs.
- **A month card on `/home`:** "October: you kept ₹16,250", computed on render, shown in the first
  days of the month. No push, no email, no timer.

## Not doing

- A ledger, journal entries, GST returns or a balance sheet.
- FIFO or average costing (latest cost stays, `docs/COST_AND_PROFIT_PLAN.md` decision 2).
- A recipe costing tool for kitchens (ingredients × grams → cost per plate). The `SPEND` method
  covers the same need without asking her to model recipes. Revisit if a kitchen asks.
- Bank or UPI statement import.
- Anything scheduled: no month-end summary job, no reminder to log expenses.

## Open questions

1. **Kitchens' default.** I propose `SPEND` (log ingredient spend) for kitchens and `ITEM_COST` for
   goods. Worth asking one or two kitchens before phase 2: do they know their grocery spend per
   week, or would they rather type a cost per plate?
2. **Who sees "what you kept".** MANAGER (as built for cost) or OWNER only? A helper with MANAGER
   rights would see the household's earnings.
3. **Plan gate.** None proposed: it is the screen most likely to keep a seller on AwaazDo, and the
   decoy tiers already differ on other things. If it is gated, gate phase 2 (running costs), never
   phase 1.
4. **Order of work.** Phase 1 needs no migration and serves the goods sellers who asked. Ship it
   first, then decide phase 2 from whether they open the tab.
