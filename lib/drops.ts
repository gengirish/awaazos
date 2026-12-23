/**
 * Drops — daily pre-order menus for home kitchens. Core rules, shared by the
 * vendor API, the public storefront and the payment paths.
 *
 * Three invariants live here and nowhere else:
 *
 *   1. **No timers.** A Drop's cut-off is evaluated lazily on every read and
 *      every order attempt (`effectiveDropStatus`). Nothing polls Postgres to
 *      flip OPEN → CLOSED, so Neon can scale to zero between orders.
 *
 *   2. **No overselling.** `placeStorefrontOrder` takes a row lock on the Drop
 *      (`SELECT … FOR UPDATE`), so concurrent orders for the same Drop serialise
 *      and the sold-count check cannot race. Home-kitchen volume is tens of
 *      orders per drop; per-drop serialisation costs nothing at that scale.
 *      A drop item whose product tracks stock (lib/inventory.ts) is also capped
 *      by that stock: after the drop row, the tracked MenuItem rows are locked
 *      in id order, and the smaller of the two limits wins (`combinedRemaining`).
 *      An item with sizes or colours (lib/item-variants.ts rule 7) is ordered
 *      by size: the drop's cap and per-order limit count every size of the
 *      item together, each tracked size's own stock caps that size (locked
 *      after the items), and the line is priced from the size, else the drop.
 *      Reopening a cancelled order (`reopenCancelledOrder`) makes it hold stock
 *      again, so it takes the same locks in the same order and must still fit.
 *
 *   3. **Sold counts are derived, never stored.** An unpaid UPI order holds its
 *      stock for PENDING_HOLD_MINUTES, then silently stops counting. Cancelling
 *      frees stock. No counter to drift, no job to expire holds.
 *
 * Money is integer paise throughout. DailySummary is credited when a storefront
 * order is *paid*, not when it is placed — unpaid orders must not inflate
 * revenue. Every move goes through markOrderPaid / cancelOrder and their two
 * mistake fixes, markOrderUnpaid and reopenCancelledOrder.
 */

import { randomBytes } from "node:crypto";

import type {
  Drop,
  DropStatus,
  FulfilmentMode,
  FulfilmentStatus,
  FulfilmentType,
  PaymentMethod,
  PaymentStatus,
  Plan,
  PrismaClient,
} from "@prisma/client";
import { Prisma } from "@prisma/client";

import { formatBillDateYYYYMMDD, getIstMonthStart, getIstTodayStart } from "@/lib/billing-period";
import { PLAN_LIMITS } from "@/lib/constants";
import { sumPaise } from "@/lib/currency";
import { deliveryFields } from "@/lib/delivery-address";
import { deliveryFeeFor, parseDeliveryAreas } from "@/lib/delivery-areas";
import { bumpOrderSignal } from "@/lib/drops-signal";
import { combinedRemaining, firstShortfall } from "@/lib/inventory";
import { lockTrackedMenuItems, lockTrackedVariants, stockLeftByMenuItem, stockLeftByVariant } from "@/lib/inventory-server";
import { stampOrderCosts } from "@/lib/item-cost-server";
import { cartLineKey, variantLineName } from "@/lib/item-variants";
import { applyOffers, giftLineName, withGiftsThatFit } from "@/lib/offers";
import { loadResolvedOffers } from "@/lib/offers-server";
import type { OrderChannel } from "@/lib/order-channel";
import { effectivePlan, isBillingLocked } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { notifyVendorInBackground, newOrderPayload } from "@/lib/push";
import { alertsAtPlacement } from "@/lib/storefront-online-paid";
import { generateReceiptToken } from "@/lib/receipt-data";

type Db = PrismaClient | Prisma.TransactionClient;

/** How long an unpaid UPI order reserves stock before it stops counting. */
export const PENDING_HOLD_MINUTES = 15;

// ─── Status ─────────────────────────────────────────────────────────

export type EffectiveDropStatus = DropStatus | "SCHEDULED";

/**
 * The status buyers and the vendor should see *right now*. Stored status is
 * only ever moved by the vendor; time-based transitions are computed here.
 */
export function effectiveDropStatus(
  drop: Pick<Drop, "status" | "opensAt" | "closesAt">,
  now: Date = new Date(),
): EffectiveDropStatus {
  if (drop.status !== "OPEN") return drop.status;
  if (now.getTime() >= drop.closesAt.getTime()) return "CLOSED";
  if (drop.opensAt && now.getTime() < drop.opensAt.getTime()) return "SCHEDULED";
  return "OPEN";
}

export function isAcceptingOrders(
  drop: Pick<Drop, "status" | "opensAt" | "closesAt">,
  now: Date = new Date(),
): boolean {
  return effectiveDropStatus(drop, now) === "OPEN";
}

/** Fulfilment types a buyer may pick for a drop. */
export function allowedFulfilmentTypes(mode: FulfilmentMode): FulfilmentType[] {
  if (mode === "BOTH") return ["DELIVERY", "PICKUP"];
  return [mode];
}

/**
 * Vendor-driven transitions. Time-driven ones (cut-off) are never stored, so a
 * drop needs no further tap once orders close.
 *
 * Nothing moves a drop into FROZEN or FULFILLED any more: those are older rows
 * from when sellers locked a drop and marked it done by hand. They stay read-only
 * (a locked one can still be unlocked).
 */
const ALLOWED_TRANSITIONS: Record<DropStatus, DropStatus[]> = {
  DRAFT: ["OPEN"],
  OPEN: ["CLOSED"],
  CLOSED: ["OPEN"],
  FROZEN: ["CLOSED"],
  FULFILLED: [],
};

/**
 * Can the vendor move `from` → `to`? Uses the *effective* status as `from`, so
 * an OPEN drop past its cut-off behaves as CLOSED (it can be reopened, which
 * requires moving closesAt forward; the caller enforces that).
 */
export function canTransition(from: EffectiveDropStatus, to: DropStatus): boolean {
  const base: DropStatus = from === "SCHEDULED" ? "OPEN" : from;
  return ALLOWED_TRANSITIONS[base].includes(to);
}

// ─── Stock holds ────────────────────────────────────────────────────

/** Prisma filter: storefront orders that currently reserve stock. */
export function stockHoldingOrderWhere(now: Date = new Date()): Prisma.TransactionWhereInput {
  const holdCutoff = new Date(now.getTime() - PENDING_HOLD_MINUTES * 60_000);
  return {
    fulfilmentStatus: { not: "CANCELLED" },
    OR: [
      { paymentStatus: "PAID" },
      { paymentMethod: "CASH" }, // pay on delivery — vendor accepted the risk
      { upiRef: { not: null } }, // buyer submitted a UTR; awaiting vendor check
      { paymentClaimedAt: { not: null } }, // buyer tapped "I've paid"; awaiting vendor check
      { fulfilmentStatus: { in: ["CONFIRMED", "DELIVERED"] } },
      // Strictly after: at exactly PENDING_HOLD_MINUTES the hold has lapsed,
      // matching `orderHoldsStock` (`< hold`) and the EXPIRED display state.
      { createdAt: { gt: holdCutoff } },
    ],
  };
}

type HoldFields = {
  fulfilmentStatus: FulfilmentStatus | null;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod;
  upiRef: string | null;
  /** Buyer's "I've paid" tap. Holds stock like a UTR until the vendor answers. */
  paymentClaimedAt: Date | null;
  createdAt: Date;
};

/** The buyer says they paid (tap or UTR) and the vendor has not answered yet. */
function hasPaymentClaim(o: Pick<HoldFields, "upiRef" | "paymentClaimedAt">): boolean {
  return !!o.upiRef || o.paymentClaimedAt !== null;
}

/** Pure twin of `stockHoldingOrderWhere` — keep the two in lockstep (tested). */
export function orderHoldsStock(o: HoldFields, now: Date = new Date()): boolean {
  if (o.fulfilmentStatus === "CANCELLED") return false;
  if (o.paymentStatus === "PAID") return true;
  if (o.paymentMethod === "CASH") return true;
  if (hasPaymentClaim(o)) return true;
  if (o.fulfilmentStatus === "CONFIRMED" || o.fulfilmentStatus === "DELIVERED") return true;
  return now.getTime() - o.createdAt.getTime() < PENDING_HOLD_MINUTES * 60_000;
}

export type OrderDisplayState =
  | "CANCELLED"
  | "DELIVERED"
  | "PAID"
  | "PAY_ON_DELIVERY"
  | "PAYMENT_SUBMITTED"
  | "AWAITING_PAYMENT"
  | "EXPIRED";

/** One label per order for boards and the buyer's order page. */
export function orderDisplayState(o: HoldFields, now: Date = new Date()): OrderDisplayState {
  if (o.fulfilmentStatus === "CANCELLED") return "CANCELLED";
  if (o.fulfilmentStatus === "DELIVERED") return "DELIVERED";
  if (o.paymentStatus === "PAID") return "PAID";
  if (o.paymentMethod === "CASH") return "PAY_ON_DELIVERY";
  if (hasPaymentClaim(o)) return "PAYMENT_SUBMITTED";
  return orderHoldsStock(o, now) ? "AWAITING_PAYMENT" : "EXPIRED";
}

/** dropItemId → quantity currently reserved by holding orders. */
export async function soldQtyByDropItem(
  db: Db,
  dropId: string,
  now: Date = new Date(),
): Promise<Map<string, number>> {
  const rows = await db.orderItem.groupBy({
    by: ["dropItemId"],
    where: {
      dropItem: { dropId },
      transaction: stockHoldingOrderWhere(now),
    },
    _sum: { qty: true },
  });
  const out = new Map<string, number>();
  for (const r of rows) {
    if (r.dropItemId) out.set(r.dropItemId, r._sum.qty ?? 0);
  }
  return out;
}

/** null maxQty = unlimited. Never negative (a vendor may lower maxQty below sold). */
export function remainingQty(maxQty: number | null, sold: number): number | null {
  if (maxQty === null) return null;
  return Math.max(0, maxQty - sold);
}

/**
 * dropItemId → units a buyer can still order right now: the drop item's own
 * cap (`maxQty` minus sold) and its product's stock left, whichever is smaller
 * (lib/inventory.ts rule 6). null = no limit. For pages; the order path checks
 * again under its locks. `drop` must already be this vendor's.
 */
export async function remainingByDropItem(
  db: Db,
  vendorId: string,
  drop: { id: string; items: { id: string; menuItemId: string; maxQty: number | null }[] },
  now: Date = new Date(),
): Promise<Map<string, number | null>> {
  const [sold, tracked] = await Promise.all([
    drop.items.some((i) => i.maxQty !== null) ? soldQtyByDropItem(db, drop.id, now) : new Map<string, number>(),
    drop.items.length > 0
      ? db.menuItem.findMany({
          where: { vendorId, id: { in: drop.items.map((i) => i.menuItemId) }, stockQty: { not: null } },
          select: { id: true, stockQty: true, stockCountedAt: true },
        })
      : [],
  ]);
  const left = await stockLeftByMenuItem(db, vendorId, tracked, now);
  return new Map(
    drop.items.map((i) => [
      i.id,
      combinedRemaining(remainingQty(i.maxQty, sold.get(i.id) ?? 0), left.get(i.menuItemId) ?? null),
    ]),
  );
}

// ─── Totals ─────────────────────────────────────────────────────────

/**
 * `total = subtotal − discount + delivery fee`. The discount comes from
 * `applyOffers` (lib/offers.ts) and never touches the delivery fee.
 */
export function computeOrderTotals(
  lines: { priceInPaise: number; qty: number }[],
  deliveryFeePaise: number,
  discountPaise = 0,
): { subtotalPaise: number; totalPaise: number } {
  const subtotalPaise = sumPaise(lines.map((l) => l.priceInPaise * l.qty));
  return { subtotalPaise, totalPaise: subtotalPaise - discountPaise + deliveryFeePaise };
}

/** 32 url-safe chars, 192 bits. The buyer's order page is keyed on this alone. */
export function generateOrderToken(): string {
  return randomBytes(24).toString("base64url");
}

// ─── Plan usage ─────────────────────────────────────────────────────

/**
 * Transactions that are real sales: every counter sale (any status — it was
 * rung up), plus storefront orders only once they are paid. Unpaid, expired
 * and cancelled pre-orders (cancel of a paid order sets REFUNDED) are excluded,
 * and so are a demo store's sample orders (`isSample`, lib/demo-store.ts).
 *
 * This is the one definition of "a bill" for the plan cap, the billing usage
 * line and analytics counts. Spread it into a `where` alongside `vendorId`;
 * it carries an `OR`, so don't combine it with another top-level `OR`.
 * `billableTxnSql` is its raw-SQL twin — keep the two in lockstep (tested).
 */
export function billableTxnWhere(): Prisma.TransactionWhereInput {
  return { isSample: false, OR: [{ source: { not: "STOREFRONT" } }, { paymentStatus: "PAID" }] };
}

/**
 * Raw-SQL twin of `billableTxnWhere`, for `$queryRaw`. Expects the
 * `transactions` table aliased as `t`.
 */
export const billableTxnSql = Prisma.sql`(NOT t."isSample" AND (t."source" <> 'STOREFRONT' OR t."paymentStatus" = 'PAID'))`;

const IST_OFFSET_MS = 330 * 60_000;

/**
 * The instant the current IST month began (00:00 IST on the 1st). Unlike
 * `getIstMonthStart` — a `@db.Date` key at 00:00 UTC, i.e. 05:30 IST — this is
 * the right lower bound for a `createdAt` timestamp.
 */
export function istMonthStartInstant(now: Date = new Date()): Date {
  return new Date(getIstMonthStart(now).getTime() - IST_OFFSET_MS);
}

/**
 * Transactions that count toward the monthly plan cap (`billableTxnWhere`).
 * An abandoned pre-order must not burn a FREE vendor's 50.
 */
export async function countBillableTxnThisMonth(
  db: Db,
  vendorId: string,
  now: Date = new Date(),
): Promise<number> {
  return db.transaction.count({
    where: {
      vendorId,
      createdAt: { gte: istMonthStartInstant(now) },
      ...billableTxnWhere(),
    },
  });
}

/** Atomic per-(vendor, IST day) bill number, same sequence as counter sales. */
export async function nextBillNumber(
  tx: Prisma.TransactionClient,
  vendorId: string,
  now: Date = new Date(),
): Promise<string> {
  const today = getIstTodayStart(now);
  const seq = await tx.billSequence.upsert({
    where: { vendorId_date: { vendorId, date: today } },
    create: { vendorId, date: today, lastSeq: 1 },
    update: { lastSeq: { increment: 1 } },
  });
  return `AWZ-${formatBillDateYYYYMMDD(today)}-${String(seq.lastSeq).padStart(4, "0")}`;
}

// ─── Place order ────────────────────────────────────────────────────

export type PlaceOrderInput = {
  /**
   * Stored plan + raw expiry + trial end; the cap uses `effectivePlan()` and
   * a locked vendor takes no orders (lib/plan.ts). Omitting `planExpiresAt`
   * means "no expiry" and omitting `trialEndsAt` means "no trial" — always
   * pass both from a DB row.
   */
  vendor: { id: string; plan: Plan; planExpiresAt?: Date | null; trialEndsAt?: Date | null };
  acceptPayOnDelivery: boolean;
  dropId: string;
  /** `variantId` names a size or colour of the line's item (lib/item-variants.ts). */
  items: DropOrderLine[];
  customerName: string;
  customerPhone: string; // E.164, already validated
  fulfilmentType: FulfilmentType;
  deliveryAddress?: string | null;
  /** Address parts beside the line (lib/delivery-address.ts); older checkouts send none. */
  deliveryLocality?: string | null;
  deliveryLandmark?: string | null;
  deliveryPincode?: string | null;
  /** VendorSettings.deliveryAreas, raw JSON (lib/delivery-areas.ts). Omitted = anywhere. */
  deliveryAreas?: unknown;
  notes?: string | null;
  paymentMethod: "UPI" | "CASH";
  /** Signed-in storefront customer, if any (lib/customer-auth.ts). */
  customerId?: string | null;
  /** lib/order-channel.ts; decided by the route from the request. */
  orderChannel?: OrderChannel | null;
  /** The store takes online payment (Razorpay or Cashfree): a UPI order alerts the seller once paid (lib/storefront-online-paid.ts). */
  takesOnlinePayment?: boolean;
  now?: Date;
};

export type PlaceOrderError =
  | { code: "drop_not_found" }
  | { code: "drop_not_open" }
  | { code: "item_not_found"; dropItemId: string; variantId?: string }
  /** The item has sizes or colours and the line named none (lib/item-variants.ts rule 2). */
  | { code: "size_required"; dropItemId: string }
  /** `variantId` set: that size's own stock is what ran out; `remaining` is that size's. */
  | { code: "sold_out"; dropItemId: string; variantId?: string; remaining: number }
  | { code: "per_order_limit"; dropItemId: string; limit: number }
  | { code: "fulfilment_unavailable" }
  | { code: "address_required" }
  | { code: "outside_delivery_area" }
  | { code: "pay_on_delivery_disabled" }
  | { code: "monthly_txn_cap_reached" }
  | { code: "orders_paused" };

export type PlacedOrder = {
  id: string;
  billNumber: string;
  orderToken: string;
  subtotalPaise: number;
  discountPaise: number;
  deliveryFeePaise: number;
  totalPaise: number;
  paymentMethod: PaymentMethod;
};

export type PlaceOrderResult = { ok: true; order: PlacedOrder } | { ok: false; error: PlaceOrderError };

class OrderRejected extends Error {
  constructor(public readonly error: PlaceOrderError) {
    super(error.code);
  }
}

/** One line of a drop order: a drop item, or one of its item's sizes. */
export type DropOrderLine = { dropItemId: string; variantId?: string | null; qty: number };

/** Merge duplicate lines for the same drop item and size ("2 laddu" tapped twice). */
export function mergeOrderLines(items: DropOrderLine[]): DropOrderLine[] {
  const merged = new Map<string, { dropItemId: string; variantId: string | null; qty: number }>();
  for (const i of items) {
    const key = cartLineKey(i.dropItemId, i.variantId);
    const prev = merged.get(key);
    merged.set(key, { dropItemId: i.dropItemId, variantId: i.variantId ?? null, qty: (prev?.qty ?? 0) + i.qty });
  }
  return Array.from(merged.values(), (l) => (l.variantId ? l : { dropItemId: l.dropItemId, qty: l.qty }));
}

export async function placeStorefrontOrder(input: PlaceOrderInput): Promise<PlaceOrderResult> {
  const now = input.now ?? new Date();
  const vendorId = input.vendor.id;
  const lines = mergeOrderLines(input.items);

  if (input.paymentMethod === "CASH" && !input.acceptPayOnDelivery) {
    return { ok: false, error: { code: "pay_on_delivery_disabled" } };
  }

  try {
    const order = await prisma.$transaction(async (tx) => {
      // Serialise all orders for this drop. Compound filter = tenant isolation.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM drops WHERE id = ${input.dropId} AND "vendorId" = ${vendorId} FOR UPDATE`;
      if (locked.length === 0) throw new OrderRejected({ code: "drop_not_found" });

      const drop = await tx.drop.findFirst({
        where: { id: input.dropId, vendorId },
        include: {
          items: {
            include: {
              menuItem: {
                select: {
                  name: true,
                  variants: { select: { id: true, label: true, priceInPaise: true, isAvailable: true } },
                },
              },
            },
          },
        },
      });
      if (!drop) throw new OrderRejected({ code: "drop_not_found" });
      if (!isAcceptingOrders(drop, now)) throw new OrderRejected({ code: "drop_not_open" });

      if (!allowedFulfilmentTypes(drop.fulfilmentMode).includes(input.fulfilmentType)) {
        throw new OrderRejected({ code: "fulfilment_unavailable" });
      }
      const delivery = deliveryFields(input);
      if (input.fulfilmentType === "DELIVERY" && !delivery.deliveryAddress) {
        throw new OrderRejected({ code: "address_required" });
      }
      // The store's delivery areas set the fee, and a locality outside them is refused.
      const areaFee = deliveryFeeFor(parseDeliveryAreas(input.deliveryAreas), input.deliveryLocality, drop.deliveryFeePaise);
      if (input.fulfilmentType === "DELIVERY" && !areaFee.ok) {
        throw new OrderRejected({ code: "outside_delivery_area" });
      }

      const byId = new Map(drop.items.map((i) => [i.id, i]));
      const sold = await soldQtyByDropItem(tx, drop.id, now);

      // Offers are priced here, from this vendor's rows, inside the same
      // transaction: the buyer's browser never sends a price or a discount.
      const offerRules = await loadResolvedOffers(tx, vendorId, { channel: "DROP", dropId: drop.id, now });

      // Product stock (lib/inventory.ts rules 4 and 6): after the drop row, lock
      // the tracked MenuItems behind the ordered lines and any gift of this drop,
      // in id order. Untracked products take no lock; only the drop cap applies.
      const giftItemFor = (menuItemId: string) => drop.items.find((i) => i.menuItemId === menuItemId);
      const tracked = await lockTrackedMenuItems(tx, vendorId, [
        ...lines.flatMap((l) => {
          const item = byId.get(l.dropItemId);
          return item ? [item.menuItemId] : [];
        }),
        ...offerRules.flatMap((o) =>
          o.freeItem && giftItemFor(o.freeItem.menuItemId) ? [o.freeItem.menuItemId] : [],
        ),
      ]);
      const stockLeft = await stockLeftByMenuItem(tx, vendorId, tracked, now);
      const remainingFor = (item: { id: string; menuItemId: string; maxQty: number | null }) =>
        combinedRemaining(remainingQty(item.maxQty, sold.get(item.id) ?? 0), stockLeft.get(item.menuItemId) ?? null);

      // Each line priced and named from its drop item, or from the size it names.
      const priced = lines.map((l) => {
        const item = byId.get(l.dropItemId);
        if (!item) throw new OrderRejected({ code: "item_not_found", dropItemId: l.dropItemId });
        const key = cartLineKey(item.id, l.variantId);
        const sizes = item.menuItem.variants;
        if (sizes.length === 0) {
          if (l.variantId) throw new OrderRejected({ code: "item_not_found", dropItemId: item.id, variantId: l.variantId });
          return { key, item, variantId: null, name: item.menuItem.name, priceInPaise: item.priceInPaise, qty: l.qty };
        }
        if (!l.variantId) throw new OrderRejected({ code: "size_required", dropItemId: item.id });
        const size = sizes.find((v) => v.id === l.variantId && v.isAvailable);
        if (!size) throw new OrderRejected({ code: "item_not_found", dropItemId: item.id, variantId: l.variantId });
        return {
          key,
          item,
          variantId: size.id,
          name: variantLineName(item.menuItem.name, size.label),
          // The size's own price, else today's price for the item in this drop.
          priceInPaise: size.priceInPaise ?? item.priceInPaise,
          qty: l.qty,
        };
      });

      // The drop's cap and per-order limit count every size of an item together.
      const qtyByDropItem = new Map<string, number>();
      for (const p of priced) qtyByDropItem.set(p.item.id, (qtyByDropItem.get(p.item.id) ?? 0) + p.qty);
      for (const [dropItemId, qty] of qtyByDropItem) {
        const item = byId.get(dropItemId)!;
        if (item.perOrderLimit !== null && qty > item.perOrderLimit) {
          throw new OrderRejected({ code: "per_order_limit", dropItemId, limit: item.perOrderLimit });
        }
        const remaining = remainingFor(item);
        if (remaining !== null && qty > remaining) {
          throw new OrderRejected({ code: "sold_out", dropItemId, remaining });
        }
      }

      // Each tracked size caps itself. Items were locked above; sizes now, in id order.
      const sized = priced.flatMap((p) => (p.variantId ? [{ ...p, variantId: p.variantId }] : []));
      const trackedSizes = await lockTrackedVariants(
        tx,
        vendorId,
        sized.map((p) => p.variantId),
      );
      const sizeLeft = await stockLeftByVariant(tx, vendorId, trackedSizes, now);
      const sizeShortfall = firstShortfall(new Map(sized.map((p) => [p.variantId, p.qty])), sizeLeft);
      if (sizeShortfall) {
        const variantId = sizeShortfall.menuItemId; // keyed by variant id here
        throw new OrderRejected({
          code: "sold_out",
          dropItemId: sized.find((p) => p.variantId === variantId)!.item.id,
          variantId,
          remaining: sizeShortfall.remaining,
        });
      }

      const planFields = {
        plan: input.vendor.plan,
        planExpiresAt: input.vendor.planExpiresAt ?? null,
        trialEndsAt: input.vendor.trialEndsAt ?? null,
      };
      // Trial over and not subscribed: the vendor can't take new orders. The
      // buyer is told the shop is paused, never why.
      if (isBillingLocked(planFields, now)) {
        throw new OrderRejected({ code: "orders_paused" });
      }
      const plan = effectivePlan(planFields, now);
      const cap = PLAN_LIMITS[plan].monthlyTxnCap;
      if (cap !== null && (await countBillableTxnThisMonth(tx, vendorId, now)) >= cap) {
        throw new OrderRejected({ code: "monthly_txn_cap_reached" });
      }

      // A gift comes out of this drop's stock (and its product's, when tracked),
      // so it has to be one of its items with enough left after the paid lines
      // (lib/offers.ts rule 6).
      const offers = withGiftsThatFit(
        offerRules,
        (menuItemId, qty) => {
          const item = giftItemFor(menuItemId);
          // No gift with sizes yet (lib/item-variants.ts rule 5): the buyer would have to pick one.
          if (!item || item.menuItem.variants.length > 0) return false;
          const remaining = remainingFor(item);
          const paid = priced.reduce((n, p) => n + (p.item.id === item.id ? p.qty : 0), 0);
          return remaining === null || remaining - paid >= qty;
        },
      );
      const offered = applyOffers(
        priced.map((p) => ({
          key: p.key,
          menuItemId: p.item.menuItemId,
          priceInPaise: p.priceInPaise,
          qty: p.qty,
        })),
        offers,
      );
      const discountByLine = new Map(offered.lines.map((l) => [l.key, l.discountPaise]));
      const appliedOffer = offered.applied;
      const discountPaise = offered.discountTotalPaise;
      const giftItem = offered.gift ? giftItemFor(offered.gift.menuItemId) : undefined;

      const deliveryFeePaise = input.fulfilmentType === "DELIVERY" && areaFee.ok ? areaFee.feePaise : 0;
      const { subtotalPaise, totalPaise } = computeOrderTotals(
        priced.map((p) => ({ priceInPaise: p.priceInPaise, qty: p.qty })),
        deliveryFeePaise,
        discountPaise,
      );

      const billNumber = await nextBillNumber(tx, vendorId, now);
      const orderToken = generateOrderToken();

      const created = await tx.transaction.create({
        data: {
          vendorId,
          billNumber,
          subtotalPaise,
          discountPaise,
          offerId: appliedOffer?.offerId ?? null,
          offerName: appliedOffer?.name ?? null,
          totalPaise,
          deliveryFeePaise,
          paymentMethod: input.paymentMethod,
          paymentStatus: "PENDING",
          customerName: input.customerName.trim(),
          customerPhone: input.customerPhone,
          source: "STOREFRONT",
          notes: input.notes?.trim() || null,
          dropId: drop.id,
          fulfilmentStatus: "PLACED",
          fulfilmentType: input.fulfilmentType,
          ...(input.fulfilmentType === "DELIVERY" ? delivery : {}),
          orderToken,
          // The rider's "Delivered" link (app/d/[token]); deliveries only.
          riderToken: input.fulfilmentType === "DELIVERY" ? generateOrderToken() : null,
          customerId: input.customerId ?? null,
          orderChannel: input.orderChannel ?? null,
          orderItems: {
            create: [
              ...priced.map((p) => ({
                menuItemId: p.item.menuItemId,
                dropItemId: p.item.id,
                variantId: p.variantId,
                name: p.name, // snapshot ("Cotton kurti – M" for a size)
                priceInPaise: p.priceInPaise,
                qty: p.qty,
                totalPaise: p.priceInPaise * p.qty,
                discountPaise: discountByLine.get(p.key) ?? 0,
              })),
              // The gift: ₹0 and outside every total, but it holds stock like any line.
              ...(offered.gift && giftItem
                ? [
                    {
                      menuItemId: offered.gift.menuItemId,
                      dropItemId: giftItem.id,
                      name: giftLineName(offered.gift.name),
                      priceInPaise: 0,
                      qty: offered.gift.qty,
                      totalPaise: 0,
                      discountPaise: 0,
                      isGift: true,
                    },
                  ]
                : []),
            ],
          },
        },
      });
      // Each line keeps the cost of this moment (lib/item-cost.ts rule 4).
      await stampOrderCosts(tx, vendorId, created.id);

      await tx.receipt.create({
        data: {
          transactionId: created.id,
          vendorId,
          receiptNumber: billNumber,
          whatsappSent: false,
          publicToken: generateReceiptToken(),
        },
      });

      return {
        id: created.id,
        billNumber,
        orderToken,
        subtotalPaise,
        discountPaise,
        deliveryFeePaise,
        totalPaise,
        paymentMethod: created.paymentMethod,
      } satisfies PlacedOrder;
    });

    // Fire-and-forget: lets the vendor's board notice without polling Postgres,
    // and pushes an alert to opted-in staff phones (lib/push.ts).
    void bumpOrderSignal(vendorId);
    if (alertsAtPlacement(input.paymentMethod, input.takesOnlinePayment ?? false)) {
      notifyVendorInBackground(
        vendorId,
        newOrderPayload({
          billNumber: order.billNumber,
          totalPaise: order.totalPaise,
          itemCount: lines.reduce((n, l) => n + l.qty, 0),
          dropId: input.dropId,
        }),
      );
    }
    return { ok: true, order };
  } catch (err) {
    if (err instanceof OrderRejected) return { ok: false, error: err.error };
    throw err;
  }
}

// ─── Payment + cancellation (keep DailySummary consistent) ──────────

/**
 * Mark a storefront order paid and credit DailySummary — exactly once.
 * The conditional `updateMany` is the idempotency guard: a webhook retry and a
 * vendor tap racing each other credit revenue once. Returns false if the order
 * was already paid, cancelled, or not this vendor's.
 *
 * Paid means accepted: a PLACED order is CONFIRMED in the same step, so the
 * seller never answers "Payment received" and then "Confirm" for one order.
 * Every payment path (seller tap, bulk, Razorpay or Cashfree webhook / verify,
 * cash at the door) comes through here. A DELIVERED order is left as it is.
 */
export async function markOrderPaid(
  tx: Prisma.TransactionClient,
  args: {
    vendorId: string;
    transactionId: string;
    upiRef?: string | null;
    razorpayOrderId?: string | null;
    razorpayPaymentId?: string | null;
    cashfreeOrderId?: string | null;
    cashfreePaymentId?: string | null;
    now?: Date;
  },
): Promise<boolean> {
  const now = args.now ?? new Date();
  const res = await tx.transaction.updateMany({
    where: {
      id: args.transactionId,
      vendorId: args.vendorId,
      paymentStatus: { not: "PAID" },
      fulfilmentStatus: { not: "CANCELLED" },
    },
    data: {
      paymentStatus: "PAID",
      paidAt: now,
      ...(args.upiRef ? { upiRef: args.upiRef } : {}),
      ...(args.razorpayOrderId ? { razorpayOrderId: args.razorpayOrderId } : {}),
      ...(args.razorpayPaymentId ? { razorpayPaymentId: args.razorpayPaymentId } : {}),
      ...(args.cashfreeOrderId ? { cashfreeOrderId: args.cashfreeOrderId } : {}),
      ...(args.cashfreePaymentId ? { cashfreePaymentId: args.cashfreePaymentId } : {}),
    },
  });
  if (res.count === 0) return false;

  await tx.transaction.updateMany({
    where: { id: args.transactionId, vendorId: args.vendorId, fulfilmentStatus: "PLACED" },
    data: { fulfilmentStatus: "CONFIRMED" },
  });

  const t = await tx.transaction.findFirstOrThrow({
    where: { id: args.transactionId, vendorId: args.vendorId },
    select: { totalPaise: true, paymentMethod: true, isSample: true, orderItems: { select: { qty: true } } },
  });
  // A demo store's sample order is not revenue (lib/demo-store.ts).
  if (t.isSample) return true;
  await applyToDailySummary(tx, {
    vendorId: args.vendorId,
    date: getIstTodayStart(now),
    totalPaise: t.totalPaise,
    itemsSold: t.orderItems.reduce((s, i) => s + i.qty, 0),
    paymentMethod: t.paymentMethod,
    sign: 1,
  });
  return true;
}

/**
 * Cancel a storefront order. A paid order becomes REFUNDED and its revenue is
 * reversed on the day it was credited. The refund itself is either the gateway's, already
 * accepted (`razorpayRefundId` / `cashfreeRefundId`, lib/storefront-order-refund.ts), or the
 * vendor's out of band. `reason` is the seller's optional code (lib/seller-cancel.ts), shown to
 * the buyer; the caller has checked it is on the list.
 */
export async function cancelOrder(
  tx: Prisma.TransactionClient,
  args: {
    vendorId: string;
    transactionId: string;
    razorpayRefundId?: string;
    cashfreeRefundId?: string;
    reason?: string | null;
    now?: Date;
  },
): Promise<boolean> {
  const now = args.now ?? new Date();
  const t = await tx.transaction.findFirst({
    where: {
      id: args.transactionId,
      vendorId: args.vendorId,
      source: "STOREFRONT",
      fulfilmentStatus: { notIn: ["CANCELLED", "DELIVERED"] },
    },
    select: {
      paymentStatus: true,
      paymentMethod: true,
      paidAt: true,
      totalPaise: true,
      isSample: true,
      orderItems: { select: { qty: true } },
    },
  });
  if (!t) return false;

  const wasPaid = t.paymentStatus === "PAID";
  const res = await tx.transaction.updateMany({
    where: { id: args.transactionId, vendorId: args.vendorId, fulfilmentStatus: { not: "CANCELLED" } },
    data: {
      fulfilmentStatus: "CANCELLED",
      cancelledAt: now,
      cancelledBy: "seller",
      cancelReason: args.reason ?? null,
      cancelNote: null,
      ...(wasPaid ? { paymentStatus: "REFUNDED" as const } : {}),
      ...(args.razorpayRefundId ? { razorpayRefundId: args.razorpayRefundId } : {}),
      ...(args.cashfreeRefundId ? { cashfreeRefundId: args.cashfreeRefundId } : {}),
    },
  });
  if (res.count === 0) return false;

  if (wasPaid && t.paidAt && !t.isSample) {
    await applyToDailySummary(tx, {
      vendorId: args.vendorId,
      date: getIstTodayStart(t.paidAt),
      totalPaise: t.totalPaise,
      itemsSold: t.orderItems.reduce((s, i) => s + i.qty, 0),
      paymentMethod: t.paymentMethod,
      sign: -1,
    });
  }
  return true;
}

/**
 * The buyer cancels their own order (lib/buyer-cancel.ts). One conditional write on the
 * rules there: still PLACED, unpaid, no claim or UTR, no open payment issue. So a seller's
 * Accept at the same moment either lands first (count 0 here) or finds a CANCELLED row.
 * No money moves: the order was never credited to DailySummary. The cut-off rule is the
 * caller's (it has the drop); this only guards what a concurrent write could change.
 */
export async function cancelOrderByBuyer(
  tx: Prisma.TransactionClient,
  args: { vendorId: string; transactionId: string; reason: string; note: string | null; now?: Date },
): Promise<boolean> {
  const res = await tx.transaction.updateMany({
    where: {
      id: args.transactionId,
      vendorId: args.vendorId,
      source: "STOREFRONT",
      fulfilmentStatus: "PLACED",
      paymentStatus: "PENDING",
      upiRef: null,
      paymentClaimedAt: null,
      paymentIssue: null,
    },
    data: {
      fulfilmentStatus: "CANCELLED",
      cancelledAt: args.now ?? new Date(),
      cancelledBy: "buyer",
      cancelReason: args.reason,
      cancelNote: args.note,
    },
  });
  return res.count === 1;
}

/**
 * The buyer asks the store to cancel (lib/cancel-request.ts). One conditional write: still
 * PLACED or CONFIRMED and never asked before, so a second tap finds nothing. Nothing else moves
 * (rule 3). Which orders may ask (rule 1) is the caller's: it has the drop and the live state.
 */
export async function requestCancelByBuyer(
  tx: Prisma.TransactionClient,
  args: { vendorId: string; transactionId: string; reason: string; note: string | null; now?: Date },
): Promise<boolean> {
  const res = await tx.transaction.updateMany({
    where: {
      id: args.transactionId,
      vendorId: args.vendorId,
      source: "STOREFRONT",
      fulfilmentStatus: { in: ["PLACED", "CONFIRMED"] },
      cancelRequestedAt: null,
    },
    data: {
      cancelRequestedAt: args.now ?? new Date(),
      cancelRequestReason: args.reason,
      cancelRequestNote: args.note,
    },
  });
  return res.count === 1;
}

/**
 * Undo a wrong "Payment received" (`mark_unpaid`): the exact reverse of what
 * `markOrderPaid` booked. PAID → PENDING, `paidAt` cleared, and the revenue,
 * items and transaction it credited come off DailySummary on the IST day they
 * went on (the `paidAt` day, as `cancelOrder` does). Manual payments only: an
 * order a gateway paid (`razorpayPaymentId` / `cashfreePaymentId`) is never touched. The PLACED →
 * CONFIRMED step is not undone: the seller has accepted the order either way.
 * A buyer's claim or UTR still on the row comes back as "Payment to check".
 * Returns false when the order isn't a paid, live, manually paid storefront order.
 */
export async function markOrderUnpaid(
  tx: Prisma.TransactionClient,
  args: { vendorId: string; transactionId: string },
): Promise<boolean> {
  const where: Prisma.TransactionWhereInput = {
    id: args.transactionId,
    vendorId: args.vendorId,
    source: "STOREFRONT",
    paymentStatus: "PAID",
    fulfilmentStatus: { not: "CANCELLED" },
    razorpayPaymentId: null,
    cashfreePaymentId: null,
  };
  const t = await tx.transaction.findFirst({
    where,
    select: { paidAt: true, totalPaise: true, paymentMethod: true, isSample: true, orderItems: { select: { qty: true } } },
  });
  if (!t) return false;

  // Conditional on still being PAID: two phones undoing at once reverse it once.
  const res = await tx.transaction.updateMany({ where, data: { paymentStatus: "PENDING", paidAt: null } });
  if (res.count === 0) return false;

  if (t.paidAt && !t.isSample) {
    await applyToDailySummary(tx, {
      vendorId: args.vendorId,
      date: getIstTodayStart(t.paidAt),
      totalPaise: t.totalPaise,
      itemsSold: t.orderItems.reduce((s, i) => s + i.qty, 0),
      paymentMethod: t.paymentMethod,
      sign: -1,
    });
  }
  return true;
}

export type ReopenOrderResult =
  | { ok: true }
  | { ok: false; code: "invalid_state" | "paid_online" | "buyer_cancelled" | "sold_out" | "out_of_stock" };

/**
 * Reopen an order the seller cancelled (`uncancel`). Only the seller cancels a
 * storefront order (`cancelOrder`), so every CANCELLED row qualifies, except one
 * Razorpay or Cashfree paid (`paid_online`): its money is refunded or owed back, so it stays closed.
 *
 * It holds stock again, so it must still fit, checked as placement does and
 * under the same locks in the same order (rule 2): the drop row (`FOR UPDATE`),
 * then the tracked MenuItem rows by id, then tracked sizes. The cancelled order
 * holds nothing, so what is left already excludes it. A drop order that no
 * longer fits the drop's caps or its products' stock is refused `sold_out`; a
 * menu order short of stock `out_of_stock`, as at checkout. Not re-checked: the
 * cut-off, `isAvailable`, the plan cap and the buyer-facing rules (per-order
 * limit, areas, slots), which were met when it was placed.
 *
 * What comes back: cancel keeps every stamp (readyAt, outForDeliveryAt, the
 * claim) and changes only `fulfilmentStatus`, `cancelledAt` and, for a paid
 * order, PAID → REFUNDED. So a paid order is restored exactly: PAID again
 * (paid orders are always CONFIRMED, `markOrderPaid`), its revenue re-credited
 * on its `paidAt` day where cancel took it off. An unpaid one comes back
 * CONFIRMED and unpaid, because PLACED vs CONFIRMED before the cancel is not
 * stored, and a reopened PLACED order past its 15-minute hold would lapse at once.
 */
export async function reopenCancelledOrder(
  tx: Prisma.TransactionClient,
  args: { vendorId: string; transactionId: string; now?: Date },
): Promise<ReopenOrderResult> {
  const now = args.now ?? new Date();
  const { vendorId, transactionId } = args;
  const where: Prisma.TransactionWhereInput = {
    id: transactionId,
    vendorId,
    source: "STOREFRONT",
    fulfilmentStatus: "CANCELLED",
  };
  const t = await tx.transaction.findFirst({
    where,
    select: {
      dropId: true,
      paymentStatus: true,
      paymentMethod: true,
      paidAt: true,
      totalPaise: true,
      isSample: true,
      razorpayPaymentId: true,
      cashfreePaymentId: true,
      cancelledBy: true,
      cancelRequestedAt: true,
      cancelRequestKeptAt: true,
      orderItems: { select: { dropItemId: true, menuItemId: true, variantId: true, qty: true } },
    },
  });
  if (!t) return { ok: false, code: "invalid_state" };
  if (t.razorpayPaymentId || t.cashfreePaymentId) return { ok: false, code: "paid_online" };
  // The buyer withdrew it (lib/buyer-cancel.ts rule 6). cancelledBy only changes on the way
  // out of PLACED, so this read can't go stale under a CANCELLED row.
  if (t.cancelledBy === "buyer") return { ok: false, code: "buyer_cancelled" };
  // Cancelled while the buyer's request to cancel was open (lib/cancel-request.ts rule 5).
  if (t.cancelRequestedAt && !t.cancelRequestKeptAt) return { ok: false, code: "buyer_cancelled" };

  const lines = t.orderItems;
  const short = t.dropId ? "sold_out" : "out_of_stock";
  if (t.dropId) {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM drops WHERE id = ${t.dropId} AND "vendorId" = ${vendorId} FOR UPDATE`;
    if (locked.length === 0) return { ok: false, code: "invalid_state" };
  }

  // A sample order never takes stock (lib/inventory.ts rule 3), so there is nothing to fit.
  if (!t.isSample) {
    const sum = (key: (l: (typeof lines)[number]) => string | null) => {
      const m = new Map<string, number>();
      for (const l of lines) {
        const k = key(l);
        if (k) m.set(k, (m.get(k) ?? 0) + l.qty);
      }
      return m;
    };

    // The drop's own caps: every line of a drop item counts, sizes and gifts included.
    if (t.dropId) {
      const byDropItem = sum((l) => l.dropItemId);
      if (byDropItem.size > 0) {
        const capped = await tx.dropItem.findMany({
          where: { dropId: t.dropId, drop: { vendorId }, id: { in: [...byDropItem.keys()] }, maxQty: { not: null } },
          select: { id: true, maxQty: true },
        });
        if (capped.length > 0) {
          const sold = await soldQtyByDropItem(tx, t.dropId, now);
          for (const d of capped) {
            const left = remainingQty(d.maxQty, sold.get(d.id) ?? 0);
            if (left !== null && (byDropItem.get(d.id) ?? 0) > left) return { ok: false, code: "sold_out" };
          }
        }
      }
    }

    // Product stock, then sizes; a line without a size counts against its item.
    const tracked = await lockTrackedMenuItems(
      tx,
      vendorId,
      lines.flatMap((l) => (l.menuItemId ? [l.menuItemId] : [])),
    );
    const left = await stockLeftByMenuItem(tx, vendorId, tracked, now);
    if (firstShortfall(sum((l) => (l.variantId ? null : l.menuItemId)), left)) return { ok: false, code: short };

    const sizeNeed = sum((l) => l.variantId);
    const trackedSizes = await lockTrackedVariants(tx, vendorId, [...sizeNeed.keys()]);
    const sizeLeft = await stockLeftByVariant(tx, vendorId, trackedSizes, now);
    if (firstShortfall(sizeNeed, sizeLeft)) return { ok: false, code: short };
  }

  // Cancel turns PAID into REFUNDED and nothing else does on a storefront order.
  const wasPaid = t.paymentStatus === "REFUNDED";
  const res = await tx.transaction.updateMany({
    where: { ...where, razorpayPaymentId: null, cashfreePaymentId: null },
    data: {
      fulfilmentStatus: "CONFIRMED",
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      cancelNote: null,
      ...(wasPaid ? { paymentStatus: "PAID" as const } : {}),
    },
  });
  if (res.count === 0) return { ok: false, code: "invalid_state" };

  if (wasPaid && t.paidAt && !t.isSample) {
    await applyToDailySummary(tx, {
      vendorId,
      date: getIstTodayStart(t.paidAt),
      totalPaise: t.totalPaise,
      itemsSold: lines.reduce((s, i) => s + i.qty, 0),
      paymentMethod: t.paymentMethod,
      sign: 1,
    });
  }
  return { ok: true };
}

async function applyToDailySummary(
  tx: Prisma.TransactionClient,
  a: {
    vendorId: string;
    date: Date;
    totalPaise: number;
    itemsSold: number;
    paymentMethod: PaymentMethod;
    sign: 1 | -1;
  },
): Promise<void> {
  const revenue = a.sign * a.totalPaise;
  const cash = a.paymentMethod === "CASH" ? revenue : 0;
  const upi = a.paymentMethod === "CASH" ? 0 : revenue;
  await tx.dailySummary.upsert({
    where: { vendorId_date: { vendorId: a.vendorId, date: a.date } },
    create: {
      vendorId: a.vendorId,
      date: a.date,
      totalRevenuePaise: Math.max(0, revenue),
      totalTransactions: a.sign > 0 ? 1 : 0,
      totalItemsSold: a.sign > 0 ? a.itemsSold : 0,
      cashRevenuePaise: Math.max(0, cash),
      upiRevenuePaise: Math.max(0, upi),
    },
    update: {
      totalRevenuePaise: { increment: revenue },
      totalTransactions: { increment: a.sign },
      totalItemsSold: { increment: a.sign * a.itemsSold },
      cashRevenuePaise: { increment: cash },
      upiRevenuePaise: { increment: upi },
    },
  });
}
