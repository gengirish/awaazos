/**
 * Which gateway, if any, takes a store's online payments: the store's own
 * Razorpay (lib/storefront-razorpay.ts: pasted keys or Connect Razorpay) or its
 * own Cashfree (lib/storefront-cashfree.ts: Connect Cashfree). Never both:
 * connecting one clears the other (docs/CASHFREE_CONNECT_PLAN.md, step 3).
 *
 * Every "does this store take online payment?" question in the app goes through
 * `isOnlinePaymentEnabled` / `onlineGateway`, so the order page, checkout, the
 * board and setup can't disagree. Server-only (it reads which env the deploy has).
 */

import { PLAN_LIMITS } from "@/lib/constants";
import { notExpiredDemoWhere } from "@/lib/demo-guard";
import type { OnlineGateway } from "@/lib/online-gateway";
import { effectivePlan, type PlanFields } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { isRazorpayOauthConfigured } from "@/lib/razorpay-oauth";
import { isSecretBoxConfigured } from "@/lib/secret-box";
import { CASHFREE_CRED_SELECT, cashfreeConnectionUsable, type CashfreeFields } from "@/lib/storefront-cashfree";
import {
  type CredFields as RazorpayFields,
  hasLiveOauthConnection,
  hasStoredRazorpayKeys,
  RAZORPAY_CRED_SELECT,
} from "@/lib/storefront-razorpay";

export type OnlineCredFields = RazorpayFields & CashfreeFields;

/** Prisma `select` for every availability check. Secrets stay encrypted: never send a row with it to a client. */
export const ONLINE_CRED_SELECT = { ...RAZORPAY_CRED_SELECT, ...CASHFREE_CRED_SELECT } as const;

/** Razorpay usable on this deploy: keys, or a live Connect Razorpay link with the partner app configured. */
function razorpayUsable(s: Partial<OnlineCredFields>, now: Date): boolean {
  return (hasLiveOauthConnection(s, now) && isRazorpayOauthConfigured()) || hasStoredRazorpayKeys(s);
}

/**
 * The gateway this store takes online payments through, or null. Plan flag
 * (STARTER and up, incl. the free trial — lib/plan.ts) + a usable connection + the
 * encryption key present on this deploy.
 */
export function onlineGateway(
  vendor: PlanFields,
  s: Partial<OnlineCredFields> | null | undefined,
  now: Date = new Date(),
): OnlineGateway | null {
  if (!s || !PLAN_LIMITS[effectivePlan(vendor, now)].razorpayLinks || !isSecretBoxConfigured()) return null;
  if (razorpayUsable(s, now)) return "razorpay";
  if (cashfreeConnectionUsable(s, now)) return "cashfree";
  return null;
}

export function isOnlinePaymentEnabled(
  vendor: PlanFields,
  s: Partial<OnlineCredFields> | null | undefined,
  now: Date = new Date(),
): boolean {
  return onlineGateway(vendor, s, now) !== null;
}

/** Vendor `select` for `vendorTakesOnlinePayment`. Carries encrypted secrets (presence only). */
export const ONLINE_PAYMENT_VENDOR_SELECT = {
  plan: true,
  planExpiresAt: true,
  trialEndsAt: true,
  settings: { select: ONLINE_CRED_SELECT },
} as const;

/** `isOnlinePaymentEnabled` for a vendor loaded with `ONLINE_PAYMENT_VENDOR_SELECT`. */
export function vendorTakesOnlinePayment(
  vendor: PlanFields & { settings: Partial<OnlineCredFields> | null },
  now: Date = new Date(),
): boolean {
  return isOnlinePaymentEnabled(vendor, vendor.settings, now);
}

/**
 * Buyer-side lookup for the public payment routes of either gateway: 192-bit
 * order token + the storefront gate (active vendor, publishStorefront, not an
 * expired demo). No customer PII selected.
 */
export async function findStorefrontOrderForPayment(slug: string, token: string) {
  return prisma.transaction.findFirst({
    where: {
      orderToken: token,
      source: "STOREFRONT",
      vendor: { slug, isActive: true, settings: { is: { publishStorefront: true } }, ...notExpiredDemoWhere() },
    },
    select: {
      id: true,
      vendorId: true,
      billNumber: true,
      totalPaise: true,
      paymentMethod: true,
      paymentStatus: true,
      fulfilmentStatus: true,
      upiRef: true,
      paymentClaimedAt: true,
      createdAt: true,
      razorpayOrderId: true,
      cashfreeOrderId: true,
      vendor: {
        select: {
          name: true,
          isDemo: true,
          plan: true,
          planExpiresAt: true,
          trialEndsAt: true,
          settings: { select: ONLINE_CRED_SELECT },
        },
      },
    },
  });
}
