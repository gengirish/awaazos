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
