import { Prisma } from "@prisma/client";

import { soldQtyByDropItem } from "@/lib/drops";
import { stockLeftByMenuItem, stockLeftByVariant } from "@/lib/inventory-server";
import { prisma } from "@/lib/prisma";
import { SUPPORT_DELETED_SHOWN, SUPPORT_DROPS_SHOWN, SUPPORT_ORDERS_PAGE_SIZE } from "@/lib/support-view";
import {
  SUPPORT_DELETED_ITEM_SELECT,
  SUPPORT_DROP_SELECT,
  SUPPORT_MENU_ITEM_SELECT,
  SUPPORT_OFFER_SELECT,
  SUPPORT_ORDER_DETAIL_SELECT,
  SUPPORT_ORDER_LIST_SELECT,
  SUPPORT_SETTINGS_SELECT,
  SUPPORT_STORE_SELECT,
} from "@/lib/support-view-selects";
import type { ParsedTransactionListQuery } from "@/lib/transaction-list-params";

/**
 * Database side of the read-only support view. Rules in the header of
 * lib/support-view.ts. Every read here is keyed on one `vendorId` whose
 * owner's grant the page has just checked (and logged); these functions do
 * not check it themselves, so call them only after `liveSupportGrant` and
 * `logSupportView` (lib/support-access-server.ts).
 *
 * The selects are hand-written allowlists in lib/support-view-selects.ts;
 * lib/__tests__/support-view.test.ts walks them and fails on any buyer-PII or
 * cost key.
 */

export type SupportOrderRow = Prisma.TransactionGetPayload<{ select: typeof SUPPORT_ORDER_LIST_SELECT }> & {
  /** The buyer's phone, last 4 digits only; null when the bill has none. */
  phoneLast4: string | null;
};
export type SupportOrderDetail = Prisma.TransactionGetPayload<{ select: typeof SUPPORT_ORDER_DETAIL_SELECT }> & {
  phoneLast4: string | null;
};

export async function loadSupportStore(vendorId: string) {
  return prisma.vendor.findUnique({ where: { id: vendorId }, select: SUPPORT_STORE_SELECT });
}

/**
 * Rule 1: the last 4 digits of each bill's buyer phone, cut in Postgres so the
 * full number never comes back. Digits only, like `lastFourDigits`.
 */
async function phoneLast4ByTxn(vendorId: string, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.$queryRaw<{ id: string; last4: string | null }[]>`
    SELECT "id", right(regexp_replace("customerPhone", '\\D', '', 'g'), 4) AS "last4"
    FROM "transactions"
    WHERE "vendorId" = ${vendorId} AND "id" IN (${Prisma.join(ids)}) AND "customerPhone" IS NOT NULL`;
  return new Map(rows.filter((r) => r.last4).map((r) => [r.id, r.last4!]));
}

function listWhere(vendorId: string, q: ParsedTransactionListQuery): Prisma.TransactionWhereInput {
  // Rule 4: the seller's /transactions filters (lib/transactions-list.ts).
  return {
    vendorId,
    archivedAt: null,
    ...(q.paymentStatus ? { paymentStatus: q.paymentStatus } : {}),
    ...(q.paymentMethod ? { paymentMethod: q.paymentMethod } : {}),
    ...(q.source ? { source: q.source } : {}),
    ...(q.from || q.to
      ? { createdAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } }
      : {}),
  };
}

export async function listSupportOrders(
  vendorId: string,
  q: ParsedTransactionListQuery,
): Promise<{ rows: SupportOrderRow[]; total: number }> {
  const where = listWhere(vendorId, q);
  const [rows, total] = await Promise.all([
    prisma.transaction.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (q.page - 1) * SUPPORT_ORDERS_PAGE_SIZE,
      take: SUPPORT_ORDERS_PAGE_SIZE,
      select: SUPPORT_ORDER_LIST_SELECT,
    }),
    prisma.transaction.count({ where }),
  ]);
  const last4 = await phoneLast4ByTxn(
    vendorId,
    rows.map((r) => r.id),
  );
  return { rows: rows.map((r) => ({ ...r, phoneLast4: last4.get(r.id) ?? null })), total };
}

/** One bill by its number within this store (support and the seller talk in bill numbers). */
export async function loadSupportOrder(vendorId: string, billNumber: string): Promise<SupportOrderDetail | null> {
  const row = await prisma.transaction.findFirst({
    where: { vendorId, billNumber, archivedAt: null },
    select: SUPPORT_ORDER_DETAIL_SELECT,
  });
  if (!row) return null;
  const last4 = await phoneLast4ByTxn(vendorId, [row.id]);
  return { ...row, phoneLast4: last4.get(row.id) ?? null };
}

// ─── Menu tab ───────────────────────────────────────────────────────

export type SupportMenuItem = Prisma.MenuItemGetPayload<{ select: typeof SUPPORT_MENU_ITEM_SELECT }>;
export type SupportOffer = Prisma.OfferGetPayload<{ select: typeof SUPPORT_OFFER_SELECT }>;

export type SupportMenu = {
  items: SupportMenuItem[];
  /** menuItemId / variantId → units left, tracked rows only (lib/inventory.ts: derived, never stored). */
  itemLeft: Map<string, number>;
  variantLeft: Map<string, number>;
  /** The newest deleted items, and how many there are in all. */
  deleted: Prisma.MenuItemGetPayload<{
    select: typeof SUPPORT_DELETED_ITEM_SELECT;
  }>[];
  deletedTotal: number;
  offers: SupportOffer[];
  /** Names of the gift items offers give away, still on the catalogue; a gift missing here is gone. */
  giftNames: Map<string, string>;
};

/** Every item on the catalogue in the store page's order, with stock left, the deleted ones and every offer. */
export async function loadSupportMenu(vendorId: string, now: Date = new Date()): Promise<SupportMenu> {
  const [items, deleted, deletedTotal, offers] = await Promise.all([
    prisma.menuItem.findMany({
      where: { vendorId, archivedAt: null },
      orderBy: [{ category: "asc" }, { sortOrder: "asc" }, { name: "asc" }],
      select: SUPPORT_MENU_ITEM_SELECT,
    }),
    prisma.menuItem.findMany({
      where: { vendorId, archivedAt: { not: null } },
      orderBy: { archivedAt: "desc" },
      take: SUPPORT_DELETED_SHOWN,
      select: SUPPORT_DELETED_ITEM_SELECT,
    }),
    prisma.menuItem.count({ where: { vendorId, archivedAt: { not: null } } }),
    prisma.offer.findMany({
      where: { vendorId },
      orderBy: { createdAt: "desc" },
      select: SUPPORT_OFFER_SELECT,
    }),
  ]);

  const trackedItems = items.filter((i) => i.stockQty !== null);
  const trackedVariants = items.flatMap((i) => i.variants.filter((v) => v.stockQty !== null));
  const giftIds = offers.flatMap((o) => (o.freeItemId ? [o.freeItemId] : []));
  const [itemLeft, variantLeft, gifts] = await Promise.all([
    trackedItems.length ? stockLeftByMenuItem(prisma, vendorId, trackedItems, now) : new Map<string, number>(),
    trackedVariants.length ? stockLeftByVariant(prisma, vendorId, trackedVariants, now) : new Map<string, number>(),
    giftIds.length
      ? prisma.menuItem.findMany({
          where: { vendorId, id: { in: giftIds }, archivedAt: null },
          select: { id: true, name: true },
        })
      : [],
  ]);
  return {
    items,
    itemLeft,
    variantLeft,
    deleted,
    deletedTotal,
    offers,
    giftNames: new Map(gifts.map((g) => [g.id, g.name])),
  };
}

// ─── Pre-orders tab ─────────────────────────────────────────────────

export type SupportDrop = Prisma.DropGetPayload<{ select: typeof SUPPORT_DROP_SELECT }> & {
  /** dropItemId → units held by orders right now (lib/drops.ts invariant 3: derived, never stored). */
  sold: Map<string, number>;
};

/** The newest pre-orders by cut-off, each with its items' sold counts. */
export async function loadSupportDrops(
  vendorId: string,
  now: Date = new Date(),
): Promise<{ drops: SupportDrop[]; total: number }> {
  const [drops, total] = await Promise.all([
    prisma.drop.findMany({
      where: { vendorId },
      orderBy: [{ closesAt: "desc" }, { createdAt: "desc" }],
      take: SUPPORT_DROPS_SHOWN,
      select: SUPPORT_DROP_SELECT,
    }),
    prisma.drop.count({ where: { vendorId } }),
  ]);
  // Through the one sold-count function, one grouped read per drop (lib/drops.ts).
  const sold = await Promise.all(
    drops.map((d) => (d.items.length ? soldQtyByDropItem(prisma, d.id, now) : new Map<string, number>())),
  );
  return { drops: drops.map((d, i) => ({ ...d, sold: sold[i]! })), total };
}

// ─── Settings tab ───────────────────────────────────────────────────

export type SupportSettingsFlags = {
  upiSet: boolean;
  razorpayKeys: boolean;
  razorpayConnected: boolean;
  /** Connected, but the refresh token ran out: the seller must reconnect. */
  razorpayNeedsReconnect: boolean;
  cashfreeConnected: boolean;
  cashfreeNeedsReconnect: boolean;
  whatsappNumberSet: boolean;
  instagramSet: boolean;
  communityLinkSet: boolean;
  slotCount: number;
  deliveryAreaCount: number;
  riderCount: number;
};

export type SupportSettingsRow = Prisma.VendorSettingsGetPayload<{ select: typeof SUPPORT_SETTINGS_SELECT }>;

type FlagRow = {
  [K in keyof SupportSettingsFlags]: SupportSettingsFlags[K] | null;
};

/**
 * The store's switches, plus yes / no for what must not reach support as a
 * value (UPI ID, Razorpay keys and tokens, Cashfree tokens, WhatsApp number, Instagram handle,
 * group link) and counts for the slot, area and rider lists (rider names and
 * phones stay put). Worked out in Postgres, so none of those values comes back.
 * The Razorpay tests mirror `hasStoredRazorpayKeys`, `hasOauthConnection` and
 * `hasLiveOauthConnection` in lib/storefront-razorpay.ts; the Cashfree ones
 * `hasCashfreeConnection` / `hasLiveCashfreeConnection` in lib/storefront-cashfree.ts.
 */
export async function loadSupportSettings(vendorId: string): Promise<{
  settings: SupportSettingsRow | null;
  flags: SupportSettingsFlags;
}> {
  const [settings, rows] = await Promise.all([
    prisma.vendorSettings.findUnique({
      where: { vendorId },
      select: SUPPORT_SETTINGS_SELECT,
    }),
    prisma.$queryRaw<FlagRow[]>`
      SELECT
        coalesce(v."upiId", '') <> '' AS "upiSet",
        (s."razorpayKeyId" IS NOT NULL AND s."razorpayKeySecretEnc" IS NOT NULL
          AND s."razorpayWebhookSecretEnc" IS NOT NULL) AS "razorpayKeys",
        (s."razorpayAccountId" IS NOT NULL AND s."razorpayAccessTokenEnc" IS NOT NULL
          AND s."razorpayRefreshTokenEnc" IS NOT NULL AND s."razorpayPublicToken" IS NOT NULL) AS "razorpayConnected",
        (s."razorpayRefreshExpiresAt" IS NULL OR s."razorpayRefreshExpiresAt" <= now()) AS "razorpayNeedsReconnect",
        (s."cashfreeMerchantId" IS NOT NULL AND s."cashfreeAccessTokenEnc" IS NOT NULL
          AND s."cashfreeRefreshTokenEnc" IS NOT NULL) AS "cashfreeConnected",
        (s."cashfreeRefreshExpiresAt" IS NULL OR s."cashfreeRefreshExpiresAt" <= now()) AS "cashfreeNeedsReconnect",
        coalesce(s."whatsappNumber", '') <> '' AS "whatsappNumberSet",
        coalesce(s."instagramHandle", '') <> '' AS "instagramSet",
        coalesce(s."whatsappCommunityUrl", '') <> '' AS "communityLinkSet",
        CASE WHEN jsonb_typeof(s."menuSlots") = 'array' THEN jsonb_array_length(s."menuSlots") ELSE 0 END AS "slotCount",
        CASE WHEN jsonb_typeof(s."deliveryAreas") = 'array' THEN jsonb_array_length(s."deliveryAreas") ELSE 0 END AS "deliveryAreaCount",
        CASE WHEN jsonb_typeof(s."deliveryRiders") = 'array' THEN jsonb_array_length(s."deliveryRiders") ELSE 0 END AS "riderCount"
      FROM "vendors" v
      LEFT JOIN "vendor_settings" s ON s."vendorId" = v."id"
      WHERE v."id" = ${vendorId}`,
  ]);
  const r = rows[0];
  const razorpayConnected = Boolean(r?.razorpayConnected);
  const cashfreeConnected = Boolean(r?.cashfreeConnected);
  return {
    settings,
    flags: {
      upiSet: Boolean(r?.upiSet),
      razorpayKeys: Boolean(r?.razorpayKeys),
      razorpayConnected,
      razorpayNeedsReconnect: razorpayConnected && Boolean(r?.razorpayNeedsReconnect),
      cashfreeConnected,
      cashfreeNeedsReconnect: cashfreeConnected && Boolean(r?.cashfreeNeedsReconnect),
      whatsappNumberSet: Boolean(r?.whatsappNumberSet),
      instagramSet: Boolean(r?.instagramSet),
      communityLinkSet: Boolean(r?.communityLinkSet),
      slotCount: Number(r?.slotCount ?? 0),
      deliveryAreaCount: Number(r?.deliveryAreaCount ?? 0),
      riderCount: Number(r?.riderCount ?? 0),
    },
  };
}
