/**
 * Vendor orders board / prep sheet — pure, client-safe helpers.
 *
 * Nothing in here touches Prisma or `node:*`, so client components can import
 * it. Server code computes `displayState` and `holdsStock` with
 * `orderDisplayState` / `orderHoldsStock` from lib/drops.ts and passes them in;
 * this module only buckets, totals and groups.
 *
 * Money is integer paise throughout.
 */

import type {
  DropStatus,
  FulfilmentStatus,
  FulfilmentType,
  PaymentMethod,
  PaymentStatus,
} from "@prisma/client";

import type { EffectiveDropStatus, OrderDisplayState } from "@/lib/drops";
import type { CancelledBy } from "@/lib/buyer-cancel";
import { sellerCancelBuyerLabel } from "@/lib/seller-cancel";
import { cancelRequestOpen } from "@/lib/cancel-request";
import type { OnlineGateway } from "@/lib/online-gateway";
import { issueOffersRefund, type PaymentIssue, refundFromLabel } from "@/lib/payment-issue";
import { formatFulfilmentWindow } from "@/lib/drops-time";
import type { OrderLineProduct } from "@/lib/order-line-product";
import { vocabularyForKind, type StoreKind } from "@/lib/store-vocabulary";

export const ORDER_DISPLAY_STATES: readonly OrderDisplayState[] = [
  "AWAITING_PAYMENT",
  "PAYMENT_SUBMITTED",
  "PAY_ON_DELIVERY",
  "PAID",
  "DELIVERED",
  "CANCELLED",
  "EXPIRED",
] as const;

export type BoardOrderItem = {
  id: string;
  dropItemId: string | null;
  /** The catalogue item; null once it was deleted (the line keeps its snapshot name). */
  menuItemId?: string | null;
  /** The size or colour (lib/item-variants.ts); null for an item without, or once deleted. */
  variantId?: string | null;
  name: string;
  qty: number;
  priceInPaise: number;
  totalPaise: number;
  /** A free-item offer's ₹0 gift line (lib/offers.ts). */
  isGift?: boolean;
  /** Which product it is: photos, category, description (lib/order-line-product.ts); null once the item is gone. */
  product?: OrderLineProduct | null;
};

/** One storefront order as the vendor board sees it (JSON-safe: dates are ISO strings). */
export type BoardOrder = {
  id: string;
  /** The drop this order belongs to, or null for an "order from menu" order. */
  dropId: string | null;
  billNumber: string;
  createdAt: string;
  customerName: string | null;
  customerPhone: string | null;
  fulfilmentType: FulfilmentType | null;
  fulfilmentStatus: FulfilmentStatus | null;
  deliveryAddress: string | null;
  /** The area part of the address (lib/delivery-address.ts); null on older orders. */
  deliveryLocality?: string | null;
  notes: string | null;
  /** Who cancelled: null on an open order and on older cancels (the seller). */
  cancelledBy?: CancelledBy | null;
  /** The buyer's reason code (lib/buyer-cancel.ts); only on a buyer cancel. */
  cancelReason?: string | null;
  /** The buyer's free text with reason "other"; staff-only, never logged or pushed. */
  cancelNote?: string | null;
  /** The buyer asked the store to cancel (ISO; lib/cancel-request.ts); null = never asked. */
  cancelRequestedAt?: string | null;
  /** The buyer's reason code for the request; staff-only. */
  cancelRequestReason?: string | null;
  /** The buyer's free text with reason "other"; staff-only, never logged or pushed. */
  cancelRequestNote?: string | null;
  /** The seller answered "Keep order" (ISO); null = not answered that way. */
  cancelRequestKeptAt?: string | null;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  upiRef: string | null;
  /** Buyer attached a payment screenshot (lib/payment-proof.ts); absent = no. */
  hasPaymentProof?: boolean;
  /** Razorpay or Cashfree took this payment. Only whether it did: the payment id stays on the server. */
  paidOnline?: boolean;
  /**
   * The gateway this order's online money is with: the one that took the payment (or the
   * flagged one), else the store's. Names it in refund and issue copy; null = no online pay.
   */
  onlineGateway?: OnlineGateway | null;
  subtotalPaise: number;
  /** Offer discount on this order (lib/offers.ts); absent or 0 when none. */
  discountPaise?: number;
  offerName?: string | null;
  deliveryFeePaise: number;
  totalPaise: number;
  /** Paid up front while the order is still unpaid; absent or 0 when none. */
  advancePaidPaise?: number;
  /**
   * When the buyer wants it (ISO), for a menu order: the start of the slot they
   * picked (lib/menu-slots.ts), with `fulfilUntil` its end; a demo order may have
   * a single time. Null = none chosen. Drop orders use the drop's window.
   */
  fulfilAt?: string | null;
  fulfilUntil?: string | null;
  /** A demo store's sample order (lib/demo-store.ts). */
  isSample?: boolean;
  /** Packed and waiting for pickup ("Mark ready", ISO); absent or null when not yet. */
  readyAt?: string | null;
  /** Handed to a rider (ISO), and who it went with; absent or null when not yet. */
  outForDeliveryAt?: string | null;
  riderName?: string | null;
  /** The rider's "Delivered" link token (/d/<token>); staff-only, delivery orders only. */
  riderToken?: string | null;
  /** The buyer's own page (/s/<slug>/o/<token>), for messages the seller sends; staff-only. */
  buyerOrderPath?: string | null;
  /** When the buyer tapped "I've received my order" (ISO); null = not yet. */
  buyerReceivedAt?: string | null;
  /** The buyer's rating of this order; staff-only, the comment included. */
  feedback?: { rating: number; comment: string | null } | null;
  /** An online payment waiting for the seller's answer (lib/payment-issue.ts); absent or null = none. */
  paymentIssue?: PaymentIssue | null;
  /** Paid through Razorpay or Cashfree, so cancelling refunds it there. Never the payment id itself. */
  refundableOnline?: boolean;
  /**
   * Cancelled, a gateway paid it and we sent no refund: the seller refunds it from that
   * gateway (`refundLeftToSeller`; the name is from when Razorpay was the only one).
   */
  refundFromRazorpay?: boolean;
  displayState: OrderDisplayState;
  holdsStock: boolean;
  bucket: BoardBucket;
  items: BoardOrderItem[];
};

/** What is still owed on an order with an advance; 0 once paid or without an advance. */
export function balanceDuePaise(o: Pick<BoardOrder, "paymentStatus" | "totalPaise" | "advancePaidPaise">): number {
  const advance = o.advancePaidPaise ?? 0;
  if (o.paymentStatus === "PAID" || advance <= 0) return 0;
  return Math.max(0, o.totalPaise - advance);
}

// ─── Stages (the board's tabs) ──────────────────────────────────────

/**
 * Where an order is in its life, one tab each, named after the seller's next job:
 * To accept → To make (To pack) → To hand over → Done. The ids stay the code's words.
 * `awaiting_online` has no tab and no count: it is listed at the end of To accept
 * under its own heading (`boardSections`), so the count matches the cards above it.
 */
export type BoardBucket = "new" | "preparing" | "ready" | "done" | "awaiting_online";
export type BoardFilter = Exclude<BoardBucket, "awaiting_online">;

export const BOARD_FILTER_IDS: readonly BoardFilter[] = ["new", "preparing", "ready", "done"];

/** A tab's name. `kind` is the store's (`storeKind`): a kitchen makes its orders, a product seller packs them. */
export function boardFilterLabel(id: BoardFilter, kind: StoreKind = "food"): string {
  switch (id) {
    case "new":
      return "To accept";
    case "preparing":
      return vocabularyForKind(kind).toMakeTab;
    case "ready":
      return "To hand over";
    case "done":
      return "Done";
  }
}

/**
 * A new order on a Razorpay store that the buyer hasn't paid yet. There is nothing
 * for the seller to do: being paid confirms it by itself, and it lapses by itself.
 * An order the seller already confirmed isn't one of these, however it got there:
 * it holds stock until they mark it paid or cancel it, so it keeps its buttons.
 */
export function isAwaitingOnlinePay(o: {
  displayState: OrderDisplayState;
  fulfilmentStatus: FulfilmentStatus | null;
  onlineStore: boolean;
}): boolean {
  return o.onlineStore && o.displayState === "AWAITING_PAYMENT" && o.fulfilmentStatus === "PLACED";
}

/**
 * Which tab an order lives under. Payment is never a stage (the card shows it as
 * a badge): a confirmed order waiting for its UPI money is Preparing, a handed-over
 * one still unpaid is Done with "Payment due" (and in To collect).
 *   - New: not accepted yet, or the buyer says they paid and the seller hasn't answered.
 *   - Preparing: accepted.
 *   - Ready: packed for pickup (`readyAt`) or out for delivery (`outForDeliveryAt`).
 *   - Done: handed over, cancelled or expired.
 * `onlineStore`: the store takes Razorpay.
 */
export function boardBucket(o: {
  displayState: OrderDisplayState;
  fulfilmentStatus: FulfilmentStatus | null;
  paymentIssue?: PaymentIssue | null;
  onlineStore?: boolean;
  readyAt?: string | Date | null;
  outForDeliveryAt?: string | Date | null;
  cancelRequestedAt?: string | Date | null;
  cancelRequestKeptAt?: string | Date | null;
}): BoardBucket {
  // Razorpay has the money, whatever became of the order: even a cancelled one needs an answer,
  // so it waits under To accept with the seller's other answers.
  if (o.paymentIssue) return "new";
  if (isAwaitingOnlinePay({ ...o, onlineStore: o.onlineStore ?? false })) return "awaiting_online";
  // The buyer asked to cancel and the seller hasn't answered: it waits under To accept, whatever its stage.
  if (cancelRequestOpen(o) && o.displayState !== "EXPIRED") return "new";
  switch (o.displayState) {
    case "CANCELLED":
    case "EXPIRED":
    case "DELIVERED":
      return "done";
    case "PAYMENT_SUBMITTED":
      return "new";
    default:
      if (o.fulfilmentStatus === "PLACED") return "new";
      return o.readyAt || o.outForDeliveryAt ? "ready" : "preparing";
  }
}

/** A tab's orders. New also lists the orders waiting for an online payment, last (nothing to do on them). */
export function filterOrders<T extends { bucket: BoardBucket }>(orders: T[], filter: BoardFilter): T[] {
  if (filter === "new") {
    return [...orders.filter((o) => o.bucket === "new"), ...orders.filter((o) => o.bucket === "awaiting_online")];
  }
  return orders.filter((o) => o.bucket === filter);
}

export function countByFilter(orders: { bucket: BoardBucket }[]): Record<BoardFilter, number> {
  const out: Record<BoardFilter, number> = { new: 0, preparing: 0, ready: 0, done: 0 };
  for (const o of orders) if (o.bucket !== "awaiting_online") out[o.bucket] += 1;
  return out;
}

export type BoardSectionId =
  | "cancel_requests"
  | "to_accept"
  | "waiting_online"
  | "to_make"
  | "waiting_pickup"
  | "ready_to_send"
  | "on_the_way"
  | "handed_over"
  | "closed";

export type BoardSection<T> = {
  id: BoardSectionId;
  heading: string;
  /** Show the heading even when it is the tab's only group: these cards are not the tab's job. */
  showHeading: boolean;
  orders: T[];
};

type SectionOrder = {
  bucket: BoardBucket;
  displayState: OrderDisplayState;
  fulfilmentType: FulfilmentType | null;
  readyAt?: string | Date | null;
  outForDeliveryAt?: string | Date | null;
  fulfilmentStatus?: FulfilmentStatus | null;
  cancelRequestedAt?: string | Date | null;
  cancelRequestKeptAt?: string | Date | null;
};

const SECTION_HEADING: Record<BoardSectionId, string> = {
  cancel_requests: "Asks to cancel",
  to_accept: "To accept",
  waiting_online: "Waiting for online payment",
  to_make: "To make",
  waiting_pickup: "Waiting for pickup",
  ready_to_send: "Ready to send",
  on_the_way: "On the way",
  handed_over: "Handed over",
  closed: "Cancelled or not paid in time",
};

/** Groups that are never the tab's own job: their heading shows even when they are alone. */
const ALWAYS_HEADED: ReadonlySet<BoardSectionId> = new Set(["waiting_online", "closed"]);

function sectionOf(o: SectionOrder): BoardSectionId {
  switch (o.bucket) {
    case "awaiting_online":
      return "waiting_online";
    case "new":
      return cancelRequestOpen({ fulfilmentStatus: o.fulfilmentStatus ?? null, cancelRequestedAt: o.cancelRequestedAt, cancelRequestKeptAt: o.cancelRequestKeptAt }) ? "cancel_requests" : "to_accept";
    case "preparing":
      return "to_make";
    case "ready":
      if (o.outForDeliveryAt) return "on_the_way";
      return o.fulfilmentType === "PICKUP" ? "waiting_pickup" : "ready_to_send";
    case "done":
      return o.displayState === "DELIVERED" ? "handed_over" : "closed";
  }
}

const SECTION_ORDER: BoardSectionId[] = [
  "cancel_requests",
  "to_accept",
  "waiting_online",
  "to_make",
  "waiting_pickup",
  "ready_to_send",
  "on_the_way",
  "handed_over",
  "closed",
];

/**
 * A tab's list in groups, each keeping the list's order. To accept ends with the
 * orders waiting for an online payment; To hand over splits into waiting for
 * pickup, ready to send and on the way; Done puts cancelled and lapsed orders
 * apart from the handed-over ones. Empty groups are left out. A heading shows
 * once a tab has two groups, and always on the groups that aren't the tab's job.
 */
export function boardSections<T extends SectionOrder>(orders: T[], kind: StoreKind = "food"): BoardSection<T>[] {
  const byId = new Map<BoardSectionId, T[]>();
  for (const o of orders) {
    const id = sectionOf(o);
    const list = byId.get(id);
    if (list) list.push(o);
    else byId.set(id, [o]);
  }
  const present = SECTION_ORDER.filter((id) => byId.has(id));
  return present.map((id) => ({
    id,
    heading: id === "to_make" ? boardFilterLabel("preparing", kind) : SECTION_HEADING[id],
    showHeading: present.length > 1 || ALWAYS_HEADED.has(id),
    orders: byId.get(id)!,
  }));
}

// ─── Search and handover filter (client-side, over the loaded list) ──

/**
 * Orders matching what the vendor typed: part of the buyer's name, part of the
 * bill number, or digits from the end of the phone number (the last 4 is what
 * she reads off a UPI app or a call log). An empty query matches everything.
 */
export function searchOrders<
  T extends { customerName: string | null; customerPhone: string | null; billNumber: string },
>(orders: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return orders;
  const digits = /^[\d\s+-]+$/.test(q) ? q.replace(/\D/g, "") : "";
  return orders.filter((o) => {
    if (o.customerName?.toLowerCase().includes(q)) return true;
    if (o.billNumber.toLowerCase().includes(q)) return true;
    if (!digits || !o.customerPhone) return false;
    const phone = o.customerPhone.replace(/\D/g, "");
    return digits.length >= 4 ? phone.endsWith(digits) : phone.slice(-4).includes(digits);
  });
}

export type HandoverFilter = "all" | "pickup" | "delivery";

/** Same split as `groupByFulfilment`: anything that is not a pickup is a delivery. */
export function filterByHandover<T extends { fulfilmentType: FulfilmentType | null }>(
  orders: T[],
  handover: HandoverFilter,
): T[] {
  if (handover === "all") return orders;
  return orders.filter((o) => (o.fulfilmentType === "PICKUP") === (handover === "pickup"));
}

// ─── Summary ────────────────────────────────────────────────────────

export type BoardSummary = {
  counts: Record<OrderDisplayState, number>;
  /** Orders still to finish: not delivered / picked up, cancelled or expired (New, Preparing and Ready). */
  activeOrders: number;
  /** Sum of totals already paid (excludes refunded / cancelled). */
  paidPaise: number;
  /** Sum of totals still to collect on live orders (UPI unpaid + pay-on-delivery). */
  pendingPaise: number;
};

type SummaryInput = {
  displayState: OrderDisplayState;
  paymentStatus: PaymentStatus;
  totalPaise: number;
  bucket?: BoardBucket;
};

/** Money nobody has committed yet isn't "to collect", so `awaiting_online` orders aren't counted. */
export function summarizeOrders(orders: SummaryInput[]): BoardSummary {
  const counts = Object.fromEntries(ORDER_DISPLAY_STATES.map((s) => [s, 0])) as Record<
    OrderDisplayState,
    number
  >;
  let paidPaise = 0;
  let pendingPaise = 0;
  let activeOrders = 0;
  for (const o of orders) {
    if (o.bucket === "awaiting_online") continue;
    counts[o.displayState] += 1;
    if (o.displayState === "CANCELLED" || o.displayState === "EXPIRED") continue;
    if (o.displayState !== "DELIVERED") activeOrders += 1;
    if (o.paymentStatus === "PAID") paidPaise += o.totalPaise;
    else pendingPaise += o.totalPaise;
  }
  return { counts, activeOrders, paidPaise, pendingPaise };
}

// ─── Prep / cook list ───────────────────────────────────────────────

export type PrepDropItem = {
  id: string;
  name: string;
  emoji: string | null;
  maxQty: number | null;
  /** The product's sizes or colours, in the seller's order; absent or empty = none. */
  sizes?: { id: string; label: string }[];
};

/** One size's share of a prep row; `variantId` null = lines that name no size (or a deleted one). */
export type PrepSize = { variantId: string | null; label: string; qty: number };

export type PrepRow = {
  dropItemId: string;
  name: string;
  emoji: string | null;
  /** Paid and free together: everything to cook. */
  qtyOrdered: number;
  /** How many of `qtyOrdered` are free-item gifts (lib/offers.ts). */
  qtyFree: number;
  maxQty: number | null;
  /** null = unlimited. Same rule as `remainingQty` in lib/drops.ts (never negative). */
  remaining: number | null;
  /** For an item with sizes: how many of `qtyOrdered` are each size, in the seller's order; else []. */
  sizes: PrepSize[];
};

/** Lines that name no size of an item that has sizes (ordered before it got them, or the size was deleted). */
export const PREP_NO_SIZE_LABEL = "Size not given";

type PrepOrderInput = {
  holdsStock: boolean;
  displayState: OrderDisplayState;
  items: { dropItemId: string | null; variantId?: string | null; qty: number; isGift?: boolean }[];
};

/**
 * Quantity to cook per drop item: only orders that hold stock and are not
 * cancelled. A free-item gift is a line on the gift's own drop item, so it
 * counts in `qtyOrdered` and again in `qtyFree`. Mirrors `soldQtyByDropItem`, so "remaining" here matches what the
 * storefront is enforcing. Order lines whose drop item was deleted are skipped
 * (they still appear on the packing list via the order itself).
 */
export function prepFromOrders(dropItems: PrepDropItem[], orders: PrepOrderInput[]): PrepRow[] {
  const qty = new Map<string, number>();
  const free = new Map<string, number>();
  // "dropItemId:variantId" (or the bare drop item id) → units.
  const bySize = new Map<string, number>();
  for (const o of orders) {
    if (!o.holdsStock || o.displayState === "CANCELLED") continue;
    for (const it of o.items) {
      if (!it.dropItemId) continue;
      qty.set(it.dropItemId, (qty.get(it.dropItemId) ?? 0) + it.qty);
      if (it.isGift) free.set(it.dropItemId, (free.get(it.dropItemId) ?? 0) + it.qty);
      const key = it.variantId ? `${it.dropItemId}:${it.variantId}` : it.dropItemId;
      bySize.set(key, (bySize.get(key) ?? 0) + it.qty);
    }
  }
  return dropItems.map((d) => {
    const ordered = qty.get(d.id) ?? 0;
    const sizes: PrepSize[] = [];
    if (d.sizes && d.sizes.length > 0) {
      let named = 0;
      for (const v of d.sizes) {
        const n = bySize.get(`${d.id}:${v.id}`) ?? 0;
        named += n;
        if (n > 0) sizes.push({ variantId: v.id, label: v.label, qty: n });
      }
      if (ordered - named > 0) sizes.push({ variantId: null, label: PREP_NO_SIZE_LABEL, qty: ordered - named });
    }
    return {
      dropItemId: d.id,
      name: d.name,
      emoji: d.emoji,
      qtyOrdered: ordered,
      qtyFree: free.get(d.id) ?? 0,
      maxQty: d.maxQty,
      remaining: d.maxQty === null ? null : Math.max(0, d.maxQty - ordered),
      sizes,
    };
  });
}

/** Orders that belong on the packing / delivery lists: holding and not cancelled. */
export function ordersToPack<T extends { holdsStock: boolean; displayState: OrderDisplayState }>(
  orders: T[],
): T[] {
  return orders.filter((o) => o.holdsStock && o.displayState !== "CANCELLED");
}

// ─── Handover (delivery / pickup list) ──────────────────────────────

export type HandoverDue =
  | { kind: "paid" }
  | { kind: "collect_cash"; amountPaise: number }
  | { kind: "unpaid_upi"; amountPaise: number };

export function handoverDue(o: {
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod;
  totalPaise: number;
}): HandoverDue {
  if (o.paymentStatus === "PAID") return { kind: "paid" };
  if (o.paymentMethod === "CASH") return { kind: "collect_cash", amountPaise: o.totalPaise };
  return { kind: "unpaid_upi", amountPaise: o.totalPaise };
}

export function groupByFulfilment<T extends { fulfilmentType: FulfilmentType | null }>(
  orders: T[],
): { delivery: T[]; pickup: T[] } {
  const delivery: T[] = [];
  const pickup: T[] = [];
  for (const o of orders) (o.fulfilmentType === "PICKUP" ? pickup : delivery).push(o);
  return { delivery, pickup };
}

// ─── Order actions ──────────────────────────────────────────────────

export const ORDER_ACTIONS = [
  "confirm",
  "mark_paid",
  "reject_payment",
  "cancel",
  "mark_ready",
  "unready",
  "dispatch",
  "deliver",
  "undeliver",
  "mark_unpaid",
  "uncancel",
  "refund_payment_issue",
  "keep_payment_issue",
  "keep_order",
  "refund_now",
] as const;
export type OrderAction = (typeof ORDER_ACTIONS)[number];

/** Once orders are frozen the list is locked; only payment / handover bookkeeping remains. */
const FROZEN_ALLOWED: ReadonlySet<OrderAction> = new Set<OrderAction>([
  "mark_paid",
  "reject_payment",
  "mark_ready",
  "unready",
  "dispatch",
  "deliver",
  "undeliver",
  "mark_unpaid",
  "refund_payment_issue",
  "keep_payment_issue",
  "refund_now",
]);

/**
 * While a cancel request is open, the only answers (lib/cancel-request.ts rule 4). `deliver` is
 * also accepted, though no card offers it: a rider's "Delivered" link at the door must still work,
 * and a handover closes the request (the order is no longer live).
 */
const REQUEST_OPEN_ALLOWED: ReadonlySet<OrderAction> = new Set<OrderAction>([
  "cancel",
  "keep_order",
  "deliver",
  "refund_payment_issue",
  "keep_payment_issue",
]);

export type ActionCheck = { ok: true } | { ok: false; error: "drop_frozen" | "invalid_state" | "paid_online" | "buyer_cancelled" };

/**
 * Pre-flight for a vendor action. The route still uses conditional
 * `updateMany` writes so a race between two phones cannot double-apply; this
 * just gives a clean 409 for the obvious cases.
 *
 * `dropStatus` is the *stored* status of the order's drop, or null for an
 * "order from menu" order (no drop, so no frozen rule).
 */
export function checkOrderAction(
  action: OrderAction,
  dropStatus: DropStatus | null,
  o: {
    fulfilmentStatus: FulfilmentStatus | null;
    paymentStatus: PaymentStatus;
    fulfilmentType?: FulfilmentType | null;
    paymentIssue?: PaymentIssue | null;
    /** `isAwaitingOnlinePay`: only cancel applies, so nothing holds its stock for good. */
    awaitingOnlinePay?: boolean;
    /** Razorpay took the payment (`razorpayPaymentId`): mark_unpaid and uncancel never apply. */
    paidOnline?: boolean;
    /** "buyer" = the buyer cancelled it: uncancel never applies (lib/buyer-cancel.ts rule 6). */
    cancelledBy?: string | null;
    /** The buyer's cancel request (lib/cancel-request.ts): while it is open only cancel / keep_order and the payment answers apply. */
    cancelRequestedAt?: string | Date | null;
    cancelRequestKeptAt?: string | Date | null;
    /** `refundLeftToSeller`: cancelled, paid online, and no refund of ours recorded. */
    refundLeft?: boolean;
  },
): ActionCheck {
  // A late payment that oversold a locked list can still come off it: that is the seller's answer.
  const lateCancel = action === "cancel" && o.paymentIssue === "paid_late_oversold";
  if ((dropStatus === "FROZEN" || dropStatus === "FULFILLED") && !FROZEN_ALLOWED.has(action) && !lateCancel) {
    return { ok: false, error: "drop_frozen" };
  }
  if (o.awaitingOnlinePay && action !== "cancel") return { ok: false, error: "invalid_state" };
  // A Razorpay payment is Razorpay's record, not the seller's tap: it is never
  // taken back by hand, and its cancelled order (refunded or to be refunded) stays closed.
  if (o.paidOnline && (action === "mark_unpaid" || action === "uncancel")) return { ok: false, error: "paid_online" };
  if (o.cancelledBy === "buyer" && action === "uncancel") return { ok: false, error: "buyer_cancelled" };
  const fs = o.fulfilmentStatus;
  // Cancelled while the buyer's request was open: they withdrew it (mirrors reopenCancelledOrder).
  if (action === "uncancel" && fs === "CANCELLED" && o.cancelRequestedAt && !o.cancelRequestKeptAt) {
    return { ok: false, error: "buyer_cancelled" };
  }
  const requestOpen = cancelRequestOpen(o);
  if (action === "keep_order") return requestOpen ? { ok: true } : { ok: false, error: "invalid_state" };
  if (requestOpen && !REQUEST_OPEN_ALLOWED.has(action)) return { ok: false, error: "invalid_state" };
  const ok = (() => {
    switch (action) {
      case "confirm":
        return fs === "PLACED";
      case "mark_paid":
        return fs !== "CANCELLED" && o.paymentStatus !== "PAID";
      case "reject_payment":
        // Whether the buyer actually claimed is checked by the conditional write.
        return fs !== "CANCELLED" && o.paymentStatus === "PENDING";
      case "cancel":
        return fs === "PLACED" || fs === "CONFIRMED";
      case "mark_ready":
        // Packed and waiting; marking it again restamps.
        return fs === "PLACED" || fs === "CONFIRMED";
      case "unready":
        // Whether it was ready or out is checked by the conditional write.
        return fs === "CONFIRMED";
      case "dispatch":
        // Handing a delivery to a rider; sending it again (another rider) restamps it.
        return o.fulfilmentType === "DELIVERY" && (fs === "PLACED" || fs === "CONFIRMED");
      case "deliver":
        return fs === "PLACED" || fs === "CONFIRMED";
      case "undeliver":
        return fs === "DELIVERED";
      case "mark_unpaid":
        // Undo a wrong "Payment received" (a cancelled paid order is REFUNDED, not PAID).
        return fs !== "CANCELLED" && o.paymentStatus === "PAID";
      case "uncancel":
        // Reopen a cancelled order; whether it still fits is checked under the locks.
        return fs === "CANCELLED";
      case "refund_payment_issue":
        return issueOffersRefund(o.paymentIssue);
      case "keep_payment_issue":
        return !!o.paymentIssue;
      case "refund_now":
        // "Refund now" on a cancelled order whose refund is still owed (lib/storefront-order-refund.ts).
        return fs === "CANCELLED" && !!o.refundLeft;
    }
  })();
  return ok ? { ok: true } : { ok: false, error: "invalid_state" };
}

/**
 * The action buttons an order card offers. Stricter than `checkOrderAction`
 * in one place: an unpaid pay-on-delivery order is "marked paid" by the
 * "Delivered · ₹X collected" tap, so plain "Mark paid" only shows for it once
 * delivered. "Not received" (`reject_payment`) is only offered while the buyer's
 * "I've paid" claim is waiting for an answer, and then "Confirm" is not: being
 * marked paid confirms the order too (`markOrderPaid`), so "Payment received"
 * is the one answer. "Mark ready" is for an order the buyer collects (a delivery
 * goes "Out for delivery" instead); "Not ready" takes either stamp back. An
 * `awaiting_online` order offers only Cancel. "Not paid yet" (`mark_unpaid`) and "Reopen
 * order" (`uncancel`) are the card's mistake fixes (`fixStatusActions`), never for an
 * order Razorpay paid. Bulk selection
 * (lib/order-bulk.ts) builds on the same list, so the card and the bulk bar never
 * disagree about what an order can do.
 */
export function availableOrderActions(
  o: {
    fulfilmentStatus: FulfilmentStatus | null;
    paymentStatus: PaymentStatus;
    paymentMethod: PaymentMethod;
    displayState?: OrderDisplayState;
    fulfilmentType?: FulfilmentType | null;
    readyAt?: string | null;
    outForDeliveryAt?: string | null;
    paymentIssue?: PaymentIssue | null;
    /** The buyer tapped "I've received my order": the handover is the next step. */
    buyerReceivedAt?: string | null;
    bucket?: BoardBucket;
    /** Razorpay took the payment: no "Not paid yet", no "Reopen order". */
    paidOnline?: boolean;
    /** "buyer" = the buyer cancelled it: no "Reopen order". */
    cancelledBy?: string | null;
    cancelRequestedAt?: string | Date | null;
    cancelRequestKeptAt?: string | Date | null;
    /** Cancelled, paid online, refund still owed (`refundLeftToSeller`): offers "Refund now". */
    refundFromRazorpay?: boolean;
  },
  frozen: boolean,
): Set<OrderAction> {
  const fs = o.fulfilmentStatus;
  const live = fs === "PLACED" || fs === "CONFIRMED";
  const out = new Set<OrderAction>();
  if (cancelRequestOpen(o)) {
    // Until the seller answers, nothing else moves the order (lib/cancel-request.ts rule 4).
    if (live && (!frozen || o.paymentIssue === "paid_late_oversold")) out.add("cancel");
    if (!frozen) out.add("keep_order");
    if (issueOffersRefund(o.paymentIssue)) out.add("refund_payment_issue");
    if (o.paymentIssue) out.add("keep_payment_issue");
    return out;
  }
  if (o.bucket === "awaiting_online") {
    if (!frozen) out.add("cancel");
    return out;
  }
  if (fs === "PLACED" && !frozen && o.displayState !== "PAYMENT_SUBMITTED") out.add("confirm");
  if (fs !== "CANCELLED" && o.paymentStatus !== "PAID" && (o.paymentMethod !== "CASH" || fs === "DELIVERED")) {
    out.add("mark_paid");
  }
  if (o.displayState === "PAYMENT_SUBMITTED") out.add("reject_payment");
  if (live && o.fulfilmentType !== "DELIVERY" && !o.readyAt) out.add("mark_ready");
  if (fs === "CONFIRMED" && (o.readyAt || o.outForDeliveryAt)) out.add("unready");
  if (live && o.fulfilmentType === "DELIVERY" && !o.outForDeliveryAt) out.add("dispatch");
  if (live) out.add("deliver");
  if (fs === "DELIVERED") out.add("undeliver");
  if (live && (!frozen || o.paymentIssue === "paid_late_oversold")) out.add("cancel");
  if (issueOffersRefund(o.paymentIssue)) out.add("refund_payment_issue");
  if (o.paymentIssue) out.add("keep_payment_issue");
  if (fs === "CANCELLED" && o.refundFromRazorpay) out.add("refund_now");
  if (fs !== "CANCELLED" && o.paymentStatus === "PAID" && !o.paidOnline) out.add("mark_unpaid");
  if (fs === "CANCELLED" && !frozen && !o.paidOnline && o.cancelledBy !== "buyer" && !(o.cancelRequestedAt && !o.cancelRequestKeptAt)) {
    out.add("uncancel");
  }
  return out;
}

/**
 * The corrective actions, in the order the card's "Fix status" list shows them.
 * Never bulk (lib/order-bulk.ts stays forward-only), never the card's big button.
 */
export const FIX_STATUS_ACTIONS = ["unready", "undeliver", "mark_unpaid", "uncancel"] as const satisfies readonly OrderAction[];
export type FixStatusAction = (typeof FIX_STATUS_ACTIONS)[number];

/**
 * What the card's "Fix status" list offers for this order right now: the
 * corrective actions `availableOrderActions` allows, so it never offers one the
 * server would refuse on state alone (stock for a reopen is checked on the server).
 */
export function fixStatusActions(o: CardOrder, frozen: boolean): FixStatusAction[] {
  const all = availableOrderActions(o, frozen);
  return FIX_STATUS_ACTIONS.filter((a) => all.has(a));
}

type CardOrder = Parameters<typeof availableOrderActions>[0];

/**
 * The one big button on a card: the next step of its stage. Always one of
 * `availableOrderActions`, so it can never offer something the card's menu (or
 * the bulk bar) would not:
 *   - a buyer's "I've paid" claim is waiting → answer it ("Yes, received",
 *     which also accepts a new order);
 *   - New → "Accept order";
 *   - Preparing → "Mark ready" (pickup) / "Out for delivery" (delivery);
 *   - Ready, or the buyer says it arrived → hand it over ("Picked up" /
 *     "Delivered", "… collected" for cash);
 *   - Done but still unpaid → "Payment received".
 */
export function primaryOrderAction(o: CardOrder, frozen: boolean): OrderAction | null {
  // An open cancel request carries its own two buttons (CancelRequestNotice).
  if (cancelRequestOpen(o)) return null;
  const actions = availableOrderActions(o, frozen);
  if (o.displayState === "PAYMENT_SUBMITTED" && actions.has("mark_paid")) return "mark_paid";
  if (actions.has("confirm")) return "confirm";
  if (o.buyerReceivedAt && actions.has("deliver")) return "deliver";
  if (actions.has("mark_ready")) return "mark_ready";
  if (actions.has("dispatch")) return "dispatch";
  if (actions.has("deliver")) return "deliver";
  if (actions.has("mark_paid")) return "mark_paid";
  return null;
}

/**
 * A single "Payment received" tap asks first unless the buyer has claimed the
 * payment: then the card already shows the claim (and the UTR) to check against.
 */
export function markPaidNeedsConfirm(o: { displayState: OrderDisplayState }): boolean {
  return o.displayState !== "PAYMENT_SUBMITTED";
}

// ─── One board, two kinds of order ──────────────────────────────────

/** What the board is showing: everything, only menu orders, or one drop (its id). */
export type BoardScope = "all" | "menu" | (string & {});

export function ordersInScope<T extends { dropId: string | null }>(orders: T[], scope: BoardScope): T[] {
  if (scope === "all") return orders;
  if (scope === "menu") return orders.filter((o) => o.dropId === null);
  return orders.filter((o) => o.dropId === scope);
}

/** The orders board narrowed to one drop. Every "orders of this drop" link and alert goes here. */
export function dropOrdersHref(dropId: string): string {
  return `/orders?drop=${encodeURIComponent(dropId)}`;
}

/** Stored FROZEN / FULFILLED: the drop's order list is locked (see `checkOrderAction`). */
export function isDropFrozen(status: DropStatus): boolean {
  return status === "FROZEN" || status === "FULFILLED";
}

/**
 * Where a vendor action on this order goes. The two route families keep their
 * own compound scope (`dropId` = this drop, or `dropId: null`), so the board
 * picks the family per order rather than one route accepting any order.
 */
export function orderActionBase(dropId: string | null): string {
  return dropId === null ? "/api/storefront-orders" : `/api/drops/${encodeURIComponent(dropId)}/orders`;
}

/** Split a bulk run by route family, keeping board order inside each group. */
export function groupIdsByDrop(orders: { id: string; dropId: string | null }[]): { dropId: string | null; ids: string[] }[] {
  const groups = new Map<string | null, string[]>();
  for (const o of orders) {
    const ids = groups.get(o.dropId);
    if (ids) ids.push(o.id);
    else groups.set(o.dropId, [o.id]);
  }
  return Array.from(groups, ([dropId, ids]) => ({ dropId, ids }));
}

// ─── Small display helpers ──────────────────────────────────────────

export function firstName(name: string | null | undefined): string {
  const n = name?.trim().split(/\s+/)[0];
  return n || "a customer";
}

/** wa.me wants digits only, country code included. */
export function whatsappHref(phoneE164: string, text?: string): string {
  const digits = phoneE164.replace(/\D/g, "");
  return text ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}` : `https://wa.me/${digits}`;
}

/**
 * What the seller's WhatsApp button says to the buyer, by where the order is.
 * `ready` is the pickup message: there is no "ready" status, the seller just
 * says so. Holds the buyer's first name, so it only ever leaves the device
 * through the seller's own WhatsApp. An open-ended message stops mid-sentence
 * for the seller to finish, so it carries no link. A cancel the seller gave a
 * reason for says it (lib/seller-cancel.ts rule 5) and ends there.
 */
export function buyerUpdateMessage(
  o: Pick<BoardOrder, "billNumber" | "customerName" | "fulfilmentType" | "fulfilmentStatus" | "outForDeliveryAt"> &
    Partial<Pick<BoardOrder, "fulfilAt" | "fulfilUntil" | "cancelledBy" | "cancelReason">>,
  vendorName: string,
  orderUrl: string | null,
  ready = false,
): string {
  const name = o.customerName?.trim().split(/\s+/)[0] || "there";
  const order = `Hi ${name}, your order ${o.billNumber} from ${vendorName}`;
  const withLink = (text: string) => (orderUrl ? `${text}\nYour order: ${orderUrl}` : text);
  if (ready) return withLink(`${order} is ready for pickup.`);
  if (o.fulfilmentStatus === "CANCELLED") {
    const reason = o.cancelledBy === "seller" ? sellerCancelBuyerLabel(o.cancelReason) : null;
    return reason ? `${order} has been cancelled: ${reason.toLowerCase()}.` : `${order} has been cancelled: `;
  }
  if (o.fulfilmentStatus === "DELIVERED") {
    return withLink(`${order} was ${o.fulfilmentType === "PICKUP" ? "picked up" : "delivered"}. Thank you!`);
  }
  if (o.fulfilmentStatus === "CONFIRMED") {
    if (o.outForDeliveryAt) return withLink(`${order} is on the way.`);
    // A menu order's slot, with its date: the buyer reads this later.
    const when = o.fulfilAt
      ? ` for ${formatFulfilmentWindow(new Date(o.fulfilAt), new Date(o.fulfilUntil ?? o.fulfilAt))}`
      : "";
    return withLink(`${order} is confirmed${when}.`);
  }
  return `Hi ${name}, about your order ${o.billNumber} from ${vendorName}: `;
}

/**
 * Client-side twin of `effectiveDropStatus` (lib/drops.ts can't be bundled for
 * the browser — it imports Prisma). Lets the board stop polling the moment the
 * cut-off passes without a refetch. Parity is enforced by a unit test.
 */
export function liveEffectiveStatus(
  drop: { status: DropStatus; opensAt: string | Date | null; closesAt: string | Date },
  now: Date = new Date(),
): EffectiveDropStatus {
  if (drop.status !== "OPEN") return drop.status;
  if (now.getTime() >= new Date(drop.closesAt).getTime()) return "CLOSED";
  if (drop.opensAt && now.getTime() < new Date(drop.opensAt).getTime()) return "SCHEDULED";
  return "OPEN";
}

/** Board polls the KV signal only while a drop can still receive orders. */
export function shouldPollForOrders(status: EffectiveDropStatus): boolean {
  return status === "OPEN" || status === "SCHEDULED";
}

export type BoardPollKind = "signal" | "fallback" | null;

/**
 * Whether the board checks for new orders on its own, and how. Nothing polls
 * unless a buyer could order right now: "order from menu" is on, or a drop is
 * open or about to open. Without KV the fallback refetches Postgres directly,
 * so it runs only while something is actually taking orders.
 */
export function boardPollKind(args: {
  acceptMenuOrders: boolean;
  dropStatuses: EffectiveDropStatus[];
  signalMode: "kv" | "fallback";
}): BoardPollKind {
  const { acceptMenuOrders, dropStatuses, signalMode } = args;
  if (signalMode === "kv") {
    return acceptMenuOrders || dropStatuses.some(shouldPollForOrders) ? "signal" : null;
  }
  return acceptMenuOrders || dropStatuses.includes("OPEN") ? "fallback" : null;
}

type ArrivingOrder = { id: string; bucket?: BoardBucket };

/**
 * "New order" detection after a refetch: ids in `next` but not in `prev`. An
 * `awaiting_online` order hasn't arrived yet. It arrives when it moves on (paid,
 * or the buyer says they paid), so a chime means money, and it lapsing is no news.
 */
export function newOrderIds(prev: ArrivingOrder[], next: ArrivingOrder[]): string[] {
  const before = new Map(prev.map((o) => [o.id, o.bucket]));
  return next
    .filter((o) => {
      if (o.bucket === "awaiting_online") return false;
      if (!before.has(o.id)) return true;
      return before.get(o.id) === "awaiting_online" && o.bucket !== "done";
    })
    .map((o) => o.id);
}

/** Where "N new orders — show" lands. An order paid online is already confirmed. */
export function newOrdersTab(unseen: { bucket: BoardBucket }[]): "new" | "preparing" {
  return unseen.length > 0 && unseen.every((o) => o.bucket === "preparing") ? "preparing" : "new";
}


// ─── What a card says ───────────────────────────────────────────────

export type OrderStatusKind =
  | "cancel_request"
  | "waiting_online"
  | "check_payment"
  | "to_accept"
  | "preparing"
  | "ready"
  | "on_the_way"
  | "handed_over"
  | "cancelled"
  | "lapsed";

/**
 * The card's status line: where the order is and what comes next, in the
 * seller's words. It is the first thing a card says, open or folded, so a card
 * found by search reads right outside its tab. Payment has its own badge
 * (`paymentBadge`); this line never talks about money except when the next step
 * is answering the buyer's "I've paid". `kind` is the store's (`storeKind`):
 * a kitchen's accepted order is "Being made", a product seller's "Being packed".
 */
export function orderStatusLine(
  o: {
    displayState: OrderDisplayState;
    fulfilmentStatus: FulfilmentStatus | null;
    fulfilmentType: FulfilmentType | null;
    readyAt?: string | Date | null;
    outForDeliveryAt?: string | Date | null;
    riderName?: string | null;
    bucket?: BoardBucket;
    cancelledBy?: string | null;
    cancelRequestedAt?: string | Date | null;
    cancelRequestKeptAt?: string | Date | null;
  },
  kind: StoreKind = "food",
): { kind: OrderStatusKind; label: string } {
  const isPickup = o.fulfilmentType === "PICKUP";
  if (cancelRequestOpen(o) && o.displayState !== "EXPIRED") return { kind: "cancel_request", label: "Customer asks to cancel" };
  if (o.bucket === "awaiting_online") return { kind: "waiting_online", label: "Waiting for online payment" };
  switch (o.displayState) {
    case "CANCELLED":
      return { kind: "cancelled", label: o.cancelledBy === "buyer" ? "Cancelled by customer" : "Cancelled" };
    case "EXPIRED":
      return { kind: "lapsed", label: "Not paid in time" };
    case "DELIVERED":
      return { kind: "handed_over", label: isPickup ? "Picked up" : "Delivered" };
    case "PAYMENT_SUBMITTED":
      return { kind: "check_payment", label: "Check payment" };
  }
  // A stamp says more than "not accepted": an order can be sent out or packed before Accept.
  if (o.outForDeliveryAt) {
    const rider = o.riderName?.trim();
    return { kind: "on_the_way", label: rider ? `On the way with ${rider}` : "On the way" };
  }
  if (o.readyAt) return { kind: "ready", label: isPickup ? "Ready for pickup" : "Ready to send" };
  if (o.fulfilmentStatus === "PLACED") return { kind: "to_accept", label: "Waiting for you to accept" };
  return { kind: "preparing", label: kind === "goods" ? "Being packed" : "Being made" };
}

export type PaymentBadgeKind = "paid" | "due" | "check" | "cash" | "unpaid";

/**
 * The payment badge on an order card: where the money stands, and only that.
 * Words always, colour only repeats them. A handed-over order still unpaid is
 * "Payment due", the one that must not be forgotten. No badge on a cancelled or
 * lapsed order, or one waiting for an online payment: the status line says it
 * all, and there is no money to act on.
 */
export function paymentBadge(o: {
  displayState: OrderDisplayState;
  paymentStatus: PaymentStatus;
  fulfilmentType: FulfilmentType | null;
  paidOnline?: boolean;
  bucket?: BoardBucket;
  refundFromRazorpay?: boolean;
  onlineGateway?: OnlineGateway | null;
}): { kind: PaymentBadgeKind; label: string } | null {
  // Money the customer is still owed, so the cancelled card says so (never "Refunded").
  if (o.displayState === "CANCELLED" && o.refundFromRazorpay) {
    return { kind: "due", label: refundFromLabel(o.onlineGateway) };
  }
  if (o.displayState === "CANCELLED" || o.displayState === "EXPIRED") return null;
  if (o.paymentStatus === "PAID") return { kind: "paid", label: o.paidOnline ? "Paid online" : "Paid" };
  if (o.bucket === "awaiting_online") return null;
  if (o.displayState === "DELIVERED") return { kind: "due", label: "Payment due" };
  if (o.displayState === "PAYMENT_SUBMITTED") return { kind: "check", label: "Customer says paid" };
  if (o.displayState === "PAY_ON_DELIVERY") {
    return { kind: "cash", label: o.fulfilmentType === "PICKUP" ? "Collect at pickup" : "Collect on delivery" };
  }
  return { kind: "unpaid", label: "Not paid yet" };
}

export type OrderProgressStep = {
  key: "accepted" | "ready" | "on_the_way" | "handed_over";
  label: string;
  done: boolean;
};

/**
 * The open card's progress row: the handover steps only, payment stays the badge.
 * A pickup is Accepted · Ready · Picked up; a delivery Accepted · On the way ·
 * Delivered. A later step done means the earlier ones are too (an order can be
 * sent out before Accept). None once there is no step left to take: handed over,
 * cancelled or lapsed, or waiting for an online payment (nothing to do yet).
 */
export function orderProgressSteps(o: {
  displayState: OrderDisplayState;
  fulfilmentStatus: FulfilmentStatus | null;
  fulfilmentType: FulfilmentType | null;
  readyAt?: string | Date | null;
  outForDeliveryAt?: string | Date | null;
  bucket?: BoardBucket;
}): OrderProgressStep[] | null {
  if (o.bucket === "awaiting_online") return null;
  if (o.displayState === "CANCELLED" || o.displayState === "EXPIRED" || o.displayState === "DELIVERED") return null;
  const isPickup = o.fulfilmentType === "PICKUP";
  const middle = isPickup ? Boolean(o.readyAt) : Boolean(o.outForDeliveryAt);
  const accepted = o.fulfilmentStatus !== "PLACED" || middle;
  return [
    { key: "accepted", label: "Accepted", done: accepted },
    isPickup
      ? { key: "ready", label: "Ready", done: middle }
      : { key: "on_the_way", label: "On the way", done: middle },
    { key: "handed_over", label: isPickup ? "Picked up" : "Delivered", done: false },
  ];
}
