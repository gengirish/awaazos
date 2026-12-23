import type {
  FulfilmentMode,
  FulfilmentStatus,
  FulfilmentType,
  OfferDiscountType,
  OrderSource,
  PaymentStatus,
  ReceiptPaper,
} from "@prisma/client";

import { formatINR } from "@/lib/currency";
import { formatIstDateTime } from "@/lib/datetime";
import { offerIsLive } from "@/lib/offers";
import { STORE_THEME_LABELS, storeTheme } from "@/lib/store-theme";
import type { StoreVocabulary } from "@/lib/store-vocabulary";

/**
 * Read-only support view (docs/SUPPORT_VIEW_PLAN.md steps 2 and 3): what support
 * sees of one store at /admin/vendors/[id]/support, in four tabs (Orders, Menu,
 * Pre-orders, Settings). Pure and client-safe; the reads are
 * lib/support-view-server.ts, the grant rules lib/support-access.ts.
 *
 * 1. Nothing here or in the server module ever carries a buyer's name, full
 *    phone, address, UTR, notes, payment screenshot, Customer row or email,
 *    nor cost price. The buyer's phone reaches support as its last 4 digits
 *    only, cut in SQL, so the full number never enters the support request.
 * 2. Support reads a store only while its owner's grant is live; each screen
 *    load writes one log row first, then reads (lib/support-access-server.ts).
 * 3. Never the seller's own list functions (`listVendorTransactions` returns
 *    whole rows): only the hand-written selects in the server module.
 * 4. Same filters as the seller's /transactions, 50 bills a page.
 * 5. Stock left and pre-order sold counts are derived on read through the
 *    seller's own functions (lib/inventory-server.ts, lib/drops.ts), never
 *    a second formula.
 * 6. Settings shows switches only. The store's UPI ID, Razorpay keys and
 *    tokens, WhatsApp number, Instagram handle, group link and riders reach
 *    the page as yes / no or a count, worked out in SQL.
 * 7. Support asks for access, never grants it: "Ask the owner" emails the
 *    store's owners a link to Settings → Help from support, and only an
 *    owner's tap there turns it on.
 */

export const SUPPORT_ORDERS_PAGE_SIZE = 50;
/** Deleted items listed on the Menu tab (newest first); the count says how many in all. */
export const SUPPORT_DELETED_SHOWN = 20;
/** Pre-orders listed (newest cut-off first). */
export const SUPPORT_DROPS_SHOWN = 12;

export const SUPPORT_TABS = ["orders", "menu", "drops", "settings"] as const;
export type SupportTab = (typeof SUPPORT_TABS)[number];

/** `?tab=` as a tab; anything else is Orders. A `?bill=` always means Orders. */
export function supportTab(raw: string, bill: string): SupportTab {
  if (bill) return "orders";
  return (SUPPORT_TABS as readonly string[]).includes(raw) ? (raw as SupportTab) : "orders";
}

/** Tab names in the seller's words: "Menu" / "Products", and "Pre-orders" (never "drops"). */
export function supportTabLabel(tab: SupportTab, vocab: Pick<StoreVocabulary, "catalogueTitle">): string {
  switch (tab) {
    case "orders":
      return "Orders";
    case "menu":
      return vocab.catalogueTitle;
    case "drops":
      return "Pre-orders";
    case "settings":
      return "Settings";
  }
}

/** Where an offer applies: "Menu orders, pre-orders (2 chosen), counter". */
export function offerChannelText(o: {
  onMenuOrders: boolean;
  onDrops: boolean;
  onPos: boolean;
  dropIds: string[];
}): string {
  const parts: string[] = [];
  if (o.onMenuOrders) parts.push("menu orders");
  if (o.onDrops) parts.push(o.dropIds.length ? `pre-orders (${o.dropIds.length} chosen)` : "pre-orders");
  if (o.onPos) parts.push("counter");
  if (parts.length === 0) return "Nowhere";
  const text = parts.join(", ");
  return text[0]!.toUpperCase() + text.slice(1);
}

/** Whether an offer is on right now, in words; "Live" exactly when `offerIsLive` says so. */
export function offerStatusText(
  o: {
    isActive: boolean;
    startsAt: Date | null;
    endsAt: Date | null;
    discountType: OfferDiscountType;
  },
  now: Date = new Date(),
): string {
  if (offerIsLive(o, now)) return "Live";
  if (!o.isActive) return "Switched off";
  if (o.startsAt && now.getTime() < o.startsAt.getTime()) return `Starts ${formatIstDateTime(o.startsAt)}`;
  if (o.endsAt && now.getTime() >= o.endsAt.getTime()) return `Ended ${formatIstDateTime(o.endsAt)}`;
  return "Not in use (kind not supported)";
}

/** "12 sold of 20", "3 sold, no cap". */
export function dropItemSoldText(sold: number, maxQty: number | null): string {
  return maxQty === null ? `${sold} sold, no cap` : `${sold} sold of ${maxQty}`;
}

const HANDOVER_LABEL: Record<FulfilmentMode, string> = {
  PICKUP: "Pickup",
  DELIVERY: "Delivery",
  BOTH: "Pickup or delivery",
};

export function handoverLabel(mode: FulfilmentMode): string {
  return HANDOVER_LABEL[mode];
}

const PAPER_LABEL: Record<ReceiptPaper, string> = {
  MM58: "58 mm roll",
  MM80: "80 mm roll",
  A4: "A4",
};

export type SupportSettingsInput = {
  settings: {
    publishStorefront: boolean;
    acceptMenuOrders: boolean;
    menuFulfilmentMode: FulfilmentMode;
    menuDeliveryFeePaise: number;
    acceptPayOnDelivery: boolean;
    acceptWhatsappOrders: boolean;
    showWhatsappOnStore: boolean;
    theme: string;
    tagline: string | null;
    taxEnabled: boolean;
    voiceLang: string;
    receiptPaper: ReceiptPaper;
    autoPrintReceipt: boolean;
  } | null;
  flags: {
    upiSet: boolean;
    razorpayKeys: boolean;
    razorpayConnected: boolean;
    razorpayNeedsReconnect: boolean;
    cashfreeConnected?: boolean;
    cashfreeNeedsReconnect?: boolean;
    whatsappNumberSet: boolean;
    instagramSet: boolean;
    communityLinkSet: boolean;
    slotCount: number;
    deliveryAreaCount: number;
    riderCount: number;
  };
};

export type SupportSettingsGroup = {
  title: string;
  rows: [label: string, value: string][];
};

const onOff = (b: boolean) => (b ? "On" : "Off");
const yesNo = (b: boolean) => (b ? "Yes" : "No");
const count = (n: number, one: string, many: string) => (n === 0 ? "None" : `${n} ${n === 1 ? one : many}`);

/** The Settings tab, grouped as the seller's Settings list is. */
export function supportSettingsGroups(
  input: SupportSettingsInput,
  vocab: Pick<StoreVocabulary, "catalogueOrdersTitle">,
): SupportSettingsGroup[] {
  const s = input.settings;
  const f = input.flags;
  const razorpay = f.razorpayConnected
    ? f.razorpayNeedsReconnect
      ? "Connected, needs reconnecting"
      : "Connected"
    : f.razorpayKeys
      ? "Keys saved"
      : "Not set up";
  const cashfree = f.cashfreeConnected
    ? f.cashfreeNeedsReconnect
      ? "Connected, needs reconnecting"
      : "Connected"
    : "Not set up";
  if (!s) {
    return [{ title: "Settings", rows: [["Saved settings", "None yet"]] }];
  }
  return [
    {
      title: "Online store",
      rows: [
        ["Store published", yesNo(s.publishStorefront)],
        ["Store colour", STORE_THEME_LABELS[storeTheme(s.theme)]],
        ["Tagline", s.tagline?.trim() ? s.tagline.trim() : "None"],
        ["Instagram linked", yesNo(f.instagramSet)],
        ["WhatsApp group or channel linked", yesNo(f.communityLinkSet)],
        ["WhatsApp button on the store", onOff(s.showWhatsappOnStore)],
      ],
    },
    {
      title: "Online orders",
      rows: [
        [vocab.catalogueOrdersTitle, onOff(s.acceptMenuOrders)],
        ["Handover for those orders", handoverLabel(s.menuFulfilmentMode)],
        ["Delivery fee", s.menuFulfilmentMode === "PICKUP" ? "—" : formatINR(s.menuDeliveryFeePaise)],
        ["Pickup and delivery times", count(f.slotCount, "weekly slot", "weekly slots")],
        ["Delivery areas", count(f.deliveryAreaCount, "area", "areas")],
        ["Riders saved", count(f.riderCount, "rider", "riders")],
        ["Orders on WhatsApp", onOff(s.acceptWhatsappOrders)],
        ["WhatsApp number saved", yesNo(f.whatsappNumberSet)],
      ],
    },
    {
      title: "Payments",
      rows: [
        ["UPI ID saved", yesNo(f.upiSet)],
        ["Pay on delivery", onOff(s.acceptPayOnDelivery)],
        ["Razorpay", razorpay],
        ["Cashfree", cashfree],
      ],
    },
    {
      title: "Counter and receipts",
      rows: [
        ["Tax", onOff(s.taxEnabled)],
        ["Voice language", s.voiceLang],
        ["Receipt paper", PAPER_LABEL[s.receiptPaper]],
        ["Print after each sale", onOff(s.autoPrintReceipt)],
      ],
    },
  ];
}

/** What kind of bill it is, in the seller's words ("Pre-order" for a drop: CLAUDE.md, store wording). */
export function supportOrderKind(row: { source: OrderSource; dropId: string | null }): string {
  if (row.source !== "STOREFRONT") return "Counter sale";
  return row.dropId ? "Pre-order" : "Menu order";
}

export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = {
  PENDING: "Not paid",
  PAID: "Paid",
  FAILED: "Failed",
  REFUNDED: "Refunded",
};

export type SupportOrderTimes = {
  createdAt: Date;
  paidAt: Date | null;
  paymentClaimedAt: Date | null;
  paymentRejectedAt: Date | null;
  readyAt: Date | null;
  outForDeliveryAt: Date | null;
  deliveredAt: Date | null;
  buyerReceivedAt: Date | null;
  cancelledAt: Date | null;
  cancelledBy?: string | null;
  cancelRequestedAt?: Date | null;
  fulfilmentStatus: FulfilmentStatus | null;
  fulfilmentType: FulfilmentType | null;
};

/**
 * The order's story as stamped times, oldest first: what a seller's question is
 * usually about ("she says she paid"). Only stamps that are set.
 */
export function supportOrderEvents(row: SupportOrderTimes): { label: string; at: Date }[] {
  const pickup = row.fulfilmentType === "PICKUP";
  const events: { label: string; at: Date | null }[] = [
    { label: "Placed", at: row.createdAt },
    { label: "Buyer said paid", at: row.paymentClaimedAt },
    { label: "Seller: not received", at: row.paymentRejectedAt },
    { label: "Marked paid", at: row.paidAt },
    { label: "Marked ready", at: row.readyAt },
    { label: "Out for delivery", at: row.outForDeliveryAt },
    { label: "Buyer said received", at: row.buyerReceivedAt },
    { label: pickup ? "Picked up" : "Handed over", at: row.deliveredAt },
    { label: "Customer asked to cancel", at: row.cancelRequestedAt ?? null },
    { label: row.cancelledBy === "buyer" ? "Cancelled by buyer" : "Cancelled", at: row.cancelledAt },
  ];
  return events
    .filter((e): e is { label: string; at: Date } => e.at !== null)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** A buyer's "I've paid" waiting on the seller: claimed, not rejected after it, not paid. */
export function paymentClaimWaiting(row: {
  paymentStatus: PaymentStatus;
  paymentClaimedAt: Date | null;
  paymentRejectedAt: Date | null;
}): boolean {
  if (row.paymentStatus === "PAID" || !row.paymentClaimedAt) return false;
  return !row.paymentRejectedAt || row.paymentRejectedAt < row.paymentClaimedAt;
}

/** The page's own links: the Orders list with its filters, or one bill. */
export function supportViewHref(
  vendorId: string,
  params: Record<string, string | number | undefined> = {},
): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") sp.set(k, String(v));
  }
  const qs = sp.toString();
  return `/admin/vendors/${encodeURIComponent(vendorId)}/support${qs ? `?${qs}` : ""}`;
}
