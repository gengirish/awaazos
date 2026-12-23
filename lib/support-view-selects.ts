import type { Prisma } from "@prisma/client";

/**
 * The support view's selects (rule 1 in lib/support-view.ts): hand-written
 * allowlists, kept apart from the queries so lib/__tests__/support-view.test.ts
 * can walk them without a database. Add a field here only if it is not buyer
 * PII and not cost; the test's denylist fails on the known ones.
 */

/** One bill on the Orders tab. */
export const SUPPORT_ORDER_LIST_SELECT = {
  id: true,
  billNumber: true,
  createdAt: true,
  source: true,
  dropId: true,
  drop: { select: { title: true } },
  orderChannel: true,
  isSample: true,
  paymentMethod: true,
  paymentStatus: true,
  paidAt: true,
  paymentClaimedAt: true,
  paymentRejectedAt: true,
  fulfilmentStatus: true,
  fulfilmentType: true,
  fulfilAt: true,
  fulfilUntil: true,
  readyAt: true,
  outForDeliveryAt: true,
  deliveredAt: true,
  buyerReceivedAt: true,
  cancelledAt: true,
  cancelledBy: true,
  cancelRequestedAt: true,
  subtotalPaise: true,
  discountPaise: true,
  offerName: true,
  deliveryFeePaise: true,
  taxPaise: true,
  totalPaise: true,
} satisfies Prisma.TransactionSelect;

/** One bill opened on its own: the list fields plus its lines and cash tender. */
export const SUPPORT_ORDER_DETAIL_SELECT = {
  ...SUPPORT_ORDER_LIST_SELECT,
  advancePaidPaise: true,
  cashReceivedPaise: true,
  changeGivenPaise: true,
  orderItems: {
    select: { id: true, name: true, priceInPaise: true, qty: true, totalPaise: true, discountPaise: true, isGift: true },
    orderBy: { id: "asc" },
  },
} satisfies Prisma.TransactionSelect;

/** The store's header on the support page: no contact details (those are on /admin/vendors). */
export const SUPPORT_STORE_SELECT = {
  id: true,
  name: true,
  slug: true,
  stallType: true,
  isActive: true,
  isDemo: true,
} satisfies Prisma.VendorSelect;

/** One catalogue row on the Menu tab: price, sizes, stock fields (left is derived), tags. Never cost. */
export const SUPPORT_MENU_ITEM_SELECT = {
  id: true,
  name: true,
  category: true,
  priceInPaise: true,
  unit: true,
  isAvailable: true,
  showOnline: true,
  tags: true,
  stockQty: true,
  stockCountedAt: true,
  lowStockAt: true,
  variants: {
    select: {
      id: true,
      label: true,
      priceInPaise: true,
      isAvailable: true,
      stockQty: true,
      stockCountedAt: true,
      lowStockAt: true,
    },
    orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
  },
} satisfies Prisma.MenuItemSelect;

/** A deleted (archived) item: enough to answer "where did my item go?". */
export const SUPPORT_DELETED_ITEM_SELECT = {
  id: true,
  name: true,
  category: true,
  archivedAt: true,
} satisfies Prisma.MenuItemSelect;

/** An offer as Settings → Offers states it (lib/offers.ts `offerRuleSummary`), plus when and where it applies. */
export const SUPPORT_OFFER_SELECT = {
  id: true,
  name: true,
  eligibility: true,
  eligibleItemIds: true,
  eligibleTag: true,
  minQty: true,
  minOrderPaise: true,
  requiredTag: true,
  requiredTagQty: true,
  discountType: true,
  percentBps: true,
  freeItemId: true,
  freeItemQty: true,
  onMenuOrders: true,
  onDrops: true,
  onPos: true,
  dropIds: true,
  isActive: true,
  startsAt: true,
  endsAt: true,
} satisfies Prisma.OfferSelect;

/** One pre-order on the Pre-orders tab: its times, status and items with their caps (sold is derived). */
export const SUPPORT_DROP_SELECT = {
  id: true,
  title: true,
  status: true,
  opensAt: true,
  closesAt: true,
  fulfilmentMode: true,
  fulfilmentStartsAt: true,
  fulfilmentEndsAt: true,
  deliveryFeePaise: true,
  showEverydayMenu: true,
  items: {
    select: {
      id: true,
      priceInPaise: true,
      maxQty: true,
      perOrderLimit: true,
      menuItem: { select: { name: true } },
    },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
  },
} satisfies Prisma.DropSelect;

/**
 * The store's switches on the Settings tab. No numbers, keys, tokens or
 * handles: Razorpay, UPI and Instagram reach the page as yes / no only,
 * worked out in SQL (lib/support-view-server.ts), and the slot and area
 * lists as counts.
 */
export const SUPPORT_SETTINGS_SELECT = {
  publishStorefront: true,
  acceptMenuOrders: true,
  menuFulfilmentMode: true,
  menuDeliveryFeePaise: true,
  acceptPayOnDelivery: true,
  acceptWhatsappOrders: true,
  showWhatsappOnStore: true,
  theme: true,
  tagline: true,
  taxEnabled: true,
  voiceLang: true,
  receiptPaper: true,
  autoPrintReceipt: true,
} satisfies Prisma.VendorSettingsSelect;
