import { PrismaClient, type Plan, type StaffRole, type UserRole } from "@prisma/client";

/**
 * Billing state can't be reached through the app (a trial takes 30 days to
 * end), so these specs set it straight in the database the dev server uses.
 *
 * Only ever against a local throwaway Postgres: when DATABASE_URL isn't
 * localhost, or BASE_URL points at a deployment, `CAN_SET_BILLING` is false
 * and the specs that need it skip themselves.
 */
const url = process.env.DATABASE_URL ?? "";
const baseUrl = process.env.BASE_URL ?? "http://localhost:3000";

export const CAN_SET_BILLING =
  /@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url) && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(baseUrl);

let client: PrismaClient | null = null;

function db(): PrismaClient {
  if (!CAN_SET_BILLING) {
    throw new Error("billing-db helper refuses to run against a non-local database or deployment");
  }
  client ??= new PrismaClient({ datasources: { db: { url } } });
  return client;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function daysFromNow(n: number): Date {
  return new Date(Date.now() + n * DAY_MS);
}

/** Set the billing columns of the vendor registered with `email` (registerVendor's creds). */
export async function setVendorBilling(
  email: string,
  data: { trialEndsAt?: Date | null; plan?: Plan; planExpiresAt?: Date | null; customPricePaise?: number | null },
): Promise<void> {
  const res = await db().vendor.updateMany({ where: { email }, data });
  if (res.count !== 1) {
    throw new Error(`setVendorBilling: expected 1 vendor for the e2e email, got ${res.count}`);
  }
}

/** The subscription on file for the vendor registered with `email`, as the webhook would leave it. */
export async function setVendorSubscription(
  email: string,
  data: { razorpaySubId: string | null; razorpaySubStatus: string | null; razorpaySubCancelAtEnd?: boolean },
): Promise<void> {
  const res = await db().vendorSettings.updateMany({ where: { vendor: { email } }, data });
  if (res.count !== 1) {
    throw new Error(`setVendorSubscription: expected 1 store for the e2e email, got ${res.count}`);
  }
}

/**
 * Give a store placeholder Razorpay keys, so its order page offers "Pay online"
 * without calling Razorpay (saving through the API validates them against it).
 * Nothing decrypts them unless a real start call runs, so specs mock that call.
 */
export async function setRazorpayKeysBySlug(slug: string): Promise<void> {
  const res = await db().vendorSettings.updateMany({
    where: { vendor: { slug } },
    data: { razorpayKeyId: "rzp_test_e2e", razorpayKeySecretEnc: "e2e", razorpayWebhookSecretEnc: "e2e" },
  });
  if (res.count !== 1) {
    throw new Error(`setRazorpayKeysBySlug: expected 1 store for the slug, got ${res.count}`);
  }
}

/** What verify or the webhook leaves behind when Razorpay has taken the money (no real Razorpay here). */
export async function markPaidOnlineByOrderId(orderId: string): Promise<void> {
  const res = await db().transaction.updateMany({
    where: { id: orderId, paymentStatus: "PENDING" },
    data: {
      paymentStatus: "PAID",
      paidAt: new Date(),
      fulfilmentStatus: "CONFIRMED",
      razorpayOrderId: "order_e2e",
      razorpayPaymentId: "pay_e2e",
    },
  });
  if (res.count !== 1) {
    throw new Error(`markPaidOnlineByOrderId: expected 1 unpaid order, got ${res.count}`);
  }
}

/**
 * Change the role of the staff member registered with `email`. Registration
 * only ever creates an OWNER and there is no staff-invite flow yet, so this is
 * the one way a spec can see the app as a CASHIER or MANAGER. Same guard as
 * above: local throwaway database only (`CAN_SET_BILLING`).
 */
/** Delivered orders with these ratings, so a spec needn't place each one through the store. */
export async function addRatedOrders(vendorId: string, ratings: readonly number[]): Promise<void> {
  for (const rating of ratings) {
    await db().orderFeedback.create({
      data: {
        rating,
        vendor: { connect: { id: vendorId } },
        transaction: {
          create: {
            vendor: { connect: { id: vendorId } },
            billNumber: `E2E-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            subtotalPaise: 7_500,
            totalPaise: 7_500,
            paymentMethod: "CASH",
            source: "STOREFRONT",
            fulfilmentStatus: "DELIVERED",
          },
        },
      },
    });
  }
}

export async function setStaffRole(email: string, role: StaffRole): Promise<void> {
  const res = await db().staffMember.updateMany({ where: { user: { email } }, data: { role } });
  if (res.count !== 1) {
    throw new Error(`setStaffRole: expected 1 staff row for the e2e email, got ${res.count}`);
  }
}

/**
 * Give the user registered with `email` a platform role. Nothing in the app
 * grants one (it is set by hand in the database), so this is the only way a
 * spec can reach /admin/*. Same guard: local throwaway database only.
 */
export async function setPlatformRole(email: string, role: UserRole): Promise<void> {
  const res = await db().user.updateMany({ where: { email }, data: { role } });
  if (res.count !== 1) {
    throw new Error(`setPlatformRole: expected 1 user for the e2e email, got ${res.count}`);
  }
}

/** The User id and platform role behind an email (no API returns another user's id). */
export async function userByEmail(email: string): Promise<{ id: string; role: UserRole } | null> {
  return db().user.findUnique({ where: { email: email.toLowerCase() }, select: { id: true, role: true } });
}

/** A vendor from before the trial existed: FREE tier, never locked. */
export function makeGrandfatheredFree(email: string): Promise<void> {
  return setVendorBilling(email, { plan: "FREE", planExpiresAt: null, trialEndsAt: null });
}

/** Referral columns of the vendor registered with `email` (local databases only). */
export async function getVendorReferral(
  email: string,
): Promise<{ id: string; referredByVendorId: string | null; trialEndsAt: Date | null }> {
  return db().vendor.findFirstOrThrow({
    where: { email },
    select: { id: true, referredByVendorId: true, trialEndsAt: true },
  });
}

/** Put a storefront order in a state only a real Razorpay payment reaches. Same guard. */
export async function setOrderPayment(
  orderId: string,
  data: {
    paymentStatus?: "PAID" | "PENDING";
    fulfilmentStatus?: "CONFIRMED" | "CANCELLED";
    razorpayPaymentId?: string | null;
    paymentIssue?: "paid_after_cancel" | "paid_late_oversold" | "paid_twice" | null;
    paymentIssuePaymentId?: string | null;
  },
): Promise<void> {
  const res = await db().transaction.updateMany({ where: { id: orderId }, data });
  if (res.count !== 1) throw new Error(`setOrderPayment: no order ${orderId}`);
}

/** The partner row behind a store, by the owner's email (lib/affiliate.ts); no API returns it. */
export async function getAffiliateReferral(
  email: string,
): Promise<{ affiliateId: string; shareBps: number; shareMonths: number | null } | null> {
  const vendor = await db().vendor.findFirstOrThrow({
    where: { email },
    select: { affiliateReferral: { select: { affiliateId: true, shareBps: true, shareMonths: true } } },
  });
  return vendor.affiliateReferral;
}

/**
 * Makes `vendorId` a store the partner brought (their terms snapshotted) and gives it one
 * `subscription.charged` of `amountPaise` (incl. GST) `ageDays` ago, so the partner earns
 * without a 30-day wait (lib/affiliate.ts rules 5 and 6). Returns nothing: read the page.
 */
export async function seedPartnerCharge(
  affiliateId: string,
  vendorId: string,
  amountPaise: number,
  ageDays: number,
): Promise<void> {
  const partner = await db().affiliate.findUniqueOrThrow({
    where: { id: affiliateId },
    select: { shareBps: true, shareMonths: true },
  });
  await db().affiliateReferral.upsert({
    where: { vendorId },
    create: { vendorId, affiliateId, shareBps: partner.shareBps, shareMonths: partner.shareMonths },
    update: {},
  });
  const tag = `${vendorId}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await db().subscriptionEvent.create({
    data: {
      vendorId,
      razorpayEventId: `evt_e2e_${tag}`,
      event: "subscription.charged",
      subscriptionId: `sub_e2e_${tag}`,
      paymentId: `pay_e2e_${tag}`,
      amountPaise,
      status: "active",
      createdAt: daysFromNow(-ageDays),
    },
  });
}

/** Each line name and saved unit cost on one bill (lib/item-cost.ts rule 4); no API returns it yet. */
export async function billLineCosts(transactionId: string): Promise<Record<string, number | null>> {
  const lines = await db().orderItem.findMany({
    where: { transactionId },
    select: { name: true, costInPaise: true },
  });
  return Object.fromEntries(lines.map((l) => [l.name, l.costInPaise]));
}

/**
 * Give an item a cover and extra photos (lib/item-photos.ts) without Vercel Blob,
 * which e2e runs don't have. `urls[0]` is the cover; use files under /public.
 */
export async function seedItemPhotos(menuItemId: string, urls: string[]): Promise<void> {
  const item = await db().menuItem.findUnique({ where: { id: menuItemId }, select: { vendorId: true } });
  if (!item) throw new Error("seedItemPhotos: no such item");
  const [cover, ...rest] = urls;
  await db().$transaction([
    db().menuItem.update({ where: { id: menuItemId }, data: { imageUrl: cover ?? null } }),
    db().menuItemImage.deleteMany({ where: { menuItemId } }),
    db().menuItemImage.createMany({
      data: rest.map((url, sortOrder) => ({ url, sortOrder, menuItemId, vendorId: item.vendorId })),
    }),
  ]);
}

/**
 * Record one support view on the live support grant of the store registered
 * with `email`, as the support view (docs/SUPPORT_VIEW_PLAN.md step 2) will.
 */
export async function addSupportView(email: string, view: string): Promise<void> {
  const grant = await db().supportAccessGrant.findFirst({
    where: { vendor: { email }, revokedAt: null, endsAt: { gt: new Date() } },
    select: { id: true, vendorId: true },
  });
  if (!grant) throw new Error("addSupportView: the e2e store has no live support grant");
  await db().supportAccessLog.create({
    data: { grantId: grant.id, vendorId: grant.vendorId, adminUserId: "e2e-admin", view },
  });
}

/**
 * Save an alert device (PushSubscription) for the owner registered with `email`,
 * as POST /api/push/subscriptions would. That route needs VAPID keys, which e2e
 * runs don't have, and a real browser push subscription. The endpoint is on a
 * push service host but made up: nothing sends to it without VAPID keys.
 */
export async function addPushDevice(email: string, label: string): Promise<{ id: string; endpoint: string }> {
  const staff = await db().staffMember.findFirstOrThrow({
    where: { user: { email: email.toLowerCase() } },
    select: { vendorId: true, userId: true },
  });
  const rand = (n: number) =>
    Array.from({ length: n }, () => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[Math.floor(Math.random() * 64)]).join("");
  const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${rand(40)}`;
  const row = await db().pushSubscription.create({
    data: { ...staff, endpoint, p256dh: rand(87), auth: rand(22), label },
    select: { id: true },
  });
  return { id: row.id, endpoint };
}

/**
 * Make the store registered with `email` look `days` days old, so it is past the "New"
 * window of the seller heartbeat and, with no paid bill, shows as at risk ("never paid").
 */
export async function backdateVendor(email: string, days: number): Promise<void> {
  const res = await db().vendor.updateMany({ where: { email }, data: { createdAt: new Date(Date.now() - days * DAY_MS) } });
  if (res.count !== 1) {
    throw new Error(`backdateVendor: expected 1 vendor for the e2e email, got ${res.count}`);
  }
}

/**
 * Put a demo store's outreach dates where a spec needs them (a follow-up sequence
 * takes 10 days to expire). Upserts its DemoPipeline row by the store's ref.
 */
export async function setDemoPipelineByRef(
  externalRef: string,
  data: { inviteSentAt?: Date | null; lastNudgeAt?: Date | null; nudgeCount?: number },
): Promise<void> {
  const vendor = await db().vendor.findUnique({ where: { demoExternalRef: externalRef }, select: { id: true } });
  if (!vendor) throw new Error(`setDemoPipelineByRef: no demo store with that ref`);
  await db().demoPipeline.upsert({ where: { vendorId: vendor.id }, create: { vendorId: vendor.id, ...data }, update: data });
}

/** Make a demo store read as claimed (isDemo off) without walking the claim flow. */
export async function markDemoClaimedByRef(externalRef: string): Promise<void> {
  const res = await db().vendor.updateMany({ where: { demoExternalRef: externalRef }, data: { isDemo: false } });
  if (res.count !== 1) throw new Error(`markDemoClaimedByRef: expected 1 store, got ${res.count}`);
}

/** When the account with `email` agreed to the Terms and our use of its details, and to which versions. */
export async function userLegalAcceptance(email: string): Promise<{ legalAcceptedAt: Date | null; legalVersion: string | null }> {
  return db().user.findUniqueOrThrow({ where: { email }, select: { legalAcceptedAt: true, legalVersion: true } });
}
