# Non-food sellers: what is left after PR #106

Status: three of the six items shipped; licence type, courier shipping and the food-word leftovers
are not started. Written 01/11/2026, refreshed 01/12/2026.

PR #106 (merged 01/11/2026) made the wording follow what the store sells: `lib/store-vocabulary.ts`,
where `storeKind(stallType)` → `food | goods`. It also added an editable pack size (`MenuItem.unit`)
and product-aware voice prompts with golden fixtures. This file lists what the original proposal
(the vertical-lexicon audit, 31/10/2026) still needs.

## Shipped since

| Item | Where it landed |
|---|---|
| Product description | `MenuItem.description` (≤ 200 chars, one line under the name; never in the voice prompt), 11468ea |
| Stock per product | Derived, never decremented: `lib/inventory.ts`, `docs/INVENTORY_PLAN.md`, a846d23 |
| One card with a size picker | `ItemVariant` (sizes and colours, stock per size): `lib/item-variants.ts`, 0d8738c |

Rules for all three are in `.cursor/rules/catalogue.mdc` and `storefront.mdc`.

## 1. Licence type + health disclaimer (S, about 0.3 week)

Goods stores only see a renamed heading ("FSSAI licence (if you have one)"). The field is still
`VendorSettings.fssaiNumber` with a 14-digit check (`FssaiNumberClient.tsx`).

- Migration: `licenceType` (`FSSAI | AYUSH | DRUG | COSMETIC | OTHER`, nullable) + `licenceNumber`;
  backfill `FSSAI` + the number where `fssaiNumber` is set. Keep `fssaiNumber` for one release,
  then drop it in a later migration (additive first: old code reads it until the deploy finishes).
- The FSSAI type keeps its 14-digit check; the others take free text (3–30 chars). Food stores
  see today's screen (FSSAI preselected, same copy).
- Store page and receipts show "Licence (as provided by the seller): AYUSH · …", with no badge
  styling. It is not a verification.
- `VendorSettings.showHealthDisclaimer` (default false), offered only to `goods` stores: a fixed
  "Not intended to diagnose, treat, cure or prevent any disease" line on the store page. Add a
  line to the terms page saying health claims and Schedule H products are not allowed.

## 2. Courier shipping (S; only if a seller ships outside their city)

A stamp like `outForDeliveryAt`, **not** a new `FulfilmentStatus`, so stock, payment, buckets and
bulk actions stay untouched.

- Migration: `Transaction.shippedAt`, `courierName`, `trackingUrl`.
- A `ship` action next to `dispatch` in `lib/storefront-order-actions.ts`, listed in
  `availableOrderActions()` for DELIVERY orders. A small form takes the courier name and a
  tracking link (`https://` only, ≤ 300 chars, rendered `rel="noopener noreferrer"`).
- The buyer page reads "Shipped · Track parcel". Push (bill number only) + `bumpOrderSignal`.
- Tenant-isolation e2e case for the action.
- Shiprocket or a similar integration is a later step: an event-driven webhook, never polling.

## 3. Leftovers and a guard

- The receipt preview in Settings still prints Masala Chai / Samosa for every store
  (`ReceiptSettingsClient.tsx`). Use `storeVocabulary()` samples.
- Ratchet test `lib/__tests__/food-words-ratchet.test.ts`: count `\b(dish|dishes|cook|cooking|
  kitchen)\b` in string literals and JSX text under `app/ components/ lib/`, excluding
  `lib/store-vocabulary.ts`, `lib/food-images.ts`, admin pages and `__tests__`, and assert the
  count ≤ a committed baseline. Lower the baseline whenever a string moves into the vocabulary.

## Later (gate: more non-food customers asking)

- More stall types for goods (`WELLNESS`, `HANDMADE`; `CLOTHING` and `SERVICES` exist) instead of
  Other, if community pages or reporting need them.
- More than two word kinds (services; a café that also sells retail jars), with a per-store
  override.
- Per-item GST rate (`MenuItem.taxBps`). This changes the single-tax-line receipt and the
  `POST /api/transactions` recompute.
- A "Reorder" link on receipts → subscriptions. Reminders are computed when a page opens, never
  by a scheduler.

## Open questions for the customer

1. Do you ship outside your city, or deliver locally? (Decides item 2.)
2. Which licence do you hold: FSSAI (nutraceutical), AYUSH or cosmetic? (Item 1's options.)
