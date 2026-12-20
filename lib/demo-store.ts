/**
 * Internal demo stores for founder outreach (docs/INTERNAL_DEMO_STORES.md).
 * Request validation lives in lib/demo-store-schema.ts.
 *
 * A demo store is an ordinary Vendor with `isDemo = true`, owned through a
 * StaffMember(OWNER) row by one internal account (DEMO_OWNER_EMAIL), never by
 * the prospect. Rules:
 *
 * - Created in ONE transaction: vendor, settings, owner membership, items,
 *   sample orders (+ order items and receipts) and the audit row.
 * - `demoExternalRef` is the idempotency key: a repeat create returns the
 *   existing store, and a racing duplicate resolves to the winner on P2002.
 * - Nothing is sent: no WhatsApp, SMS, email or Web Push. Sample orders are
 *   written directly, not through placeMenuOrder (which pushes to devices).
 * - Sample orders carry `isSample` and never credit DailySummary.
 * - UPI is always DEMO_UPI_ID. The prospect's phone is kept as the WhatsApp
 *   number with both public opt-ins off, so it is not shown until they claim.
 * - Handover stores only a SHA-256 of the claim token; claiming creates the
 *   prospect's User with their own password (or, when the invited email already
 *   has an account, adds the store to it once that account's password checks
 *   out), moves ownership, flips `isDemo`, starts the trial and archives (or
 *   deletes) the sample orders.
 * - Every create, delete, handover and claim writes a DemoAuditLog row (no PII).
 *   "create" rows double as the 20-per-day rate limit, so it fails closed.
 */
import { createHash, randomBytes } from "node:crypto";

import { Prisma, type StallType } from "@prisma/client";

import { TRIAL_DAYS } from "@/lib/constants";
import {
  DEMO_CLAIM_TTL_DAYS,
  DEMO_CREATES_PER_DAY,
  DEMO_FULFILMENT,
  DEMO_UPI_ID,
  demoStallType,
  demoVoiceLang,
  itemKey,
  type DemoSampleOrderInput,
  type DemoStoreCreateInput,
} from "@/lib/demo-store-schema";
import { computeOrderTotals, generateOrderToken, nextBillNumber } from "@/lib/drops";
import { normaliseInstagramHandle } from "@/lib/instagram";
import { loadMenuCreateContext, prepareMenuItemCreate } from "@/lib/menu-create";
import { defaultEmoji } from "@/lib/menu-emoji";
import { suggestEmoji } from "@/lib/menu-suggestions";
import { hashPassword, verifyPassword } from "@/lib/password";
import { checkPasswordPolicy } from "@/lib/password-strength";
import { normaliseIndianMobile } from "@/lib/phone";
import { prisma } from "@/lib/prisma";
import { generateReceiptToken } from "@/lib/receipt-data";
import { appBaseUrl } from "@/lib/storefront-razorpay";
import { newVendorSlug } from "@/lib/store-slug";
import { storeKind, storeVocabulary } from "@/lib/store-vocabulary";
import { legalAcceptance } from "@/lib/legal-version";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Sample orders are back-dated this far apart, newest first, so the board looks lived in. */
const SAMPLE_ORDER_SPACING_MS = 47 * 60 * 1000;

export class DemoStoreError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    /** Words for the person, when the code alone doesn't say what to fix. */
    public readonly reason?: string,
  ) {
    super(code);
  }
}

export type DemoStoreSummary = {
  store_id: string;
  slug: string;
  public_url: string;
  owner_login_hint: null;
  created: boolean;
};

export function publicStoreUrl(slug: string): string {
  return `${appBaseUrl()}/s/${slug}`;
}

export function claimUrl(token: string): string {
  return `${appBaseUrl()}/claim/${token}`;
}

export function hashClaimToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function summary(v: { id: string; slug: string }, created: boolean): DemoStoreSummary {
  return { store_id: v.id, slug: v.slug, public_url: publicStoreUrl(v.slug), owner_login_hint: null, created };
}

function isUniqueViolation(err: unknown, field: string): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== "P2002") return false;
  const target = err.meta?.target;
  return (Array.isArray(target) ? target.join(" ") : String(target ?? "")).includes(field);
}

function demoOwnerEmail(): string {
  return (process.env.DEMO_OWNER_EMAIL ?? "").trim().toLowerCase();
}

/** The internal account that owns every demo store. Created on first use, with no password. */
async function demoOwnerId(tx: Prisma.TransactionClient): Promise<string> {
  const email = demoOwnerEmail();
  if (!email) throw new DemoStoreError(503, "demo_owner_not_configured");
  const user = await tx.user.upsert({
    where: { email },
    create: { email, name: "IntelliForge Demo", role: "USER" },
    update: {},
    select: { id: true },
  });
  return user.id;
}

// ─── Create ─────────────────────────────────────────────────────────

export type CreateDemoStoreOptions = {
  /** When an unclaimed store-builder demo store lapses → `Vendor.demoExpiresAt`. Unset = never. */
  demoExpiresAt?: Date;
  /** Clock for tests (rate-limit window, sample-order back-dating). */
  now?: Date;
  /** Creates per actor in 24 h. Default DEMO_CREATES_PER_DAY; the public /try flow (one actor) sets its own. */
  dailyCap?: number;
};

export async function createDemoStore(
  input: DemoStoreCreateInput,
  actor: string,
  opts: CreateDemoStoreOptions = {},
): Promise<DemoStoreSummary> {
  const now = opts.now ?? new Date();
  const existing = await prisma.vendor.findUnique({
    where: { demoExternalRef: input.external_ref },
    select: { id: true, slug: true, isDemo: true, isActive: true },
  });
  // Soft-deleted (lib/demo-pipeline-server.ts): its link is dead, so don't report it as built.
  if (existing?.isDemo && !existing.isActive) throw new DemoStoreError(409, "ref_deleted");
  if (existing) return summary(existing, false);

  const recent = await prisma.demoAuditLog.count({
    where: { action: "create", actor, createdAt: { gt: new Date(now.getTime() - DAY_MS) } },
  });
  if (recent >= (opts.dailyCap ?? DEMO_CREATES_PER_DAY)) throw new DemoStoreError(429, "rate_limited");

  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const vendor = await prisma.$transaction(
        (tx) => writeDemoStore(tx, input, actor, now, opts.demoExpiresAt ?? null),
        { timeout: 20_000 },
      );
      return summary(vendor, true);
    } catch (err) {
      if (isUniqueViolation(err, "demoExternalRef")) {
        const winner = await prisma.vendor.findUnique({
          where: { demoExternalRef: input.external_ref },
          select: { id: true, slug: true },
        });
        if (winner) return summary(winner, false);
      }
      if (isUniqueViolation(err, "slug")) continue;
      throw err;
    }
  }
  throw new DemoStoreError(409, "slug_unavailable");
}

async function writeDemoStore(
  tx: Prisma.TransactionClient,
  input: DemoStoreCreateInput,
  actor: string,
  now: Date,
  demoExpiresAt: Date | null,
): Promise<{ id: string; slug: string }> {
  const { profile } = input;
  const ownerId = await demoOwnerId(tx);
  const instagram = normaliseInstagramHandle(profile.instagram) || null;
  const displayPhone = profile.display_phone ? normaliseIndianMobile(profile.display_phone) : null;
  const { stallType, stallTypeOther } = demoStallType(profile.category);
  // A jewellery store's items must not fall back to a 🍽️.
  const kind = storeKind(stallType);
  const fallbackEmoji = defaultEmoji(storeVocabulary(stallType));

  const vendor = await tx.vendor.create({
    data: {
      slug: newVendorSlug(profile.name),
      name: profile.name,
      ownerName: "IntelliForge demo",
      upiId: DEMO_UPI_ID,
      upiName: profile.name,
      stallType,
      stallTypeOther,
      city: profile.area ?? null,
      onboardingDone: true,
      // No trial: billingAccess() treats trialEndsAt = null as "free", never
      // locked. The trial starts when the prospect claims the store.
      trialEndsAt: null,
      isDemo: true,
      demoExternalRef: input.external_ref,
      demoExpiresAt,
      settings: {
        create: {
          publishStorefront: true,
          acceptMenuOrders: true,
          acceptPayOnDelivery: true,
          menuFulfilmentMode: DEMO_FULFILMENT[profile.fulfilment],
          menuDeliveryFeePaise: profile.delivery_fee_paise,
          instagramHandle: instagram,
          whatsappNumber: displayPhone,
          acceptWhatsappOrders: false,
          showWhatsappOnStore: false,
          voiceLang: demoVoiceLang(profile.languages),
          tagline: profile.tagline ?? null,
          ...(profile.theme ? { theme: profile.theme } : {}),
        },
      },
      staff: { create: { userId: ownerId, name: "IntelliForge demo", role: "OWNER" } },
      ...(input.contact_name ? { demoPipeline: { create: { contactName: input.contact_name } } } : {}),
    },
    select: { id: true, slug: true },
  });

  const ctx = await loadMenuCreateContext(tx, vendor.id);
  const menu = new Map<string, { id: string; name: string; priceInPaise: number }>();
  for (const item of input.items) {
    const data = prepareMenuItemCreate(ctx, vendor.id, {
      name: item.name,
      priceInPaise: item.price_paise,
      aliases: [],
      tags: [],
      emoji: suggestEmoji(item.name, kind) ?? fallbackEmoji,
      category: item.category ?? "General",
      description: item.description ?? null,
      hsnCode: null,
      isPopular: false,
      isAvailable: true,
      showOnline: true,
    });
    const row = await tx.menuItem.create({
      data: { ...data, unit: item.unit ?? null, priceIsSample: item.sample_price === true },
      select: { id: true, name: true, priceInPaise: true },
    });
    menu.set(itemKey(item.name), row);
  }

  // Oldest first, so bill numbers rise with createdAt like real orders.
  // Delivery-only stores get delivery samples (no address); otherwise pickup.
  const fulfilmentType = profile.fulfilment === "delivery" ? "DELIVERY" : "PICKUP";
  const orders = input.sample_orders;
  for (let i = 0; i < orders.length; i++) {
    const createdAt = new Date(now.getTime() - (orders.length - i) * SAMPLE_ORDER_SPACING_MS);
    await writeSampleOrder(tx, vendor.id, orders[i]!, menu, createdAt, fulfilmentType);
  }

  await tx.demoAuditLog.create({
    data: { action: "create", externalRef: input.external_ref, vendorId: vendor.id, actor },
  });
  return vendor;
}

/** Order fields a sample order's status and advance map to. Pure; exported for tests. */
export function samplePaymentFields(
  order: Pick<DemoSampleOrderInput, "status" | "advance_paid_paise">,
  totalPaise: number,
  createdAt: Date,
) {
  // Delivered means the balance was collected at handover, as the board's
  // "Delivered · ₹X collected" tap records it.
  const fullyPaid = order.advance_paid_paise >= totalPaise || order.status === "delivered";
  const cancelled = order.status === "cancelled";
  return {
    // An unpaid order without an advance is pay-on-delivery, so the board
    // does not show it as an expired UPI hold.
    paymentMethod: order.advance_paid_paise > 0 ? ("UPI" as const) : ("CASH" as const),
    paymentStatus: fullyPaid ? (cancelled ? ("REFUNDED" as const) : ("PAID" as const)) : ("PENDING" as const),
    paidAt: fullyPaid ? createdAt : null,
    advancePaidPaise: fullyPaid ? 0 : order.advance_paid_paise,
    fulfilmentStatus: (
      { placed: "PLACED", confirmed: "CONFIRMED", delivered: "DELIVERED", cancelled: "CANCELLED" } as const
    )[order.status],
    cancelledAt: cancelled ? createdAt : null,
  };
}

async function writeSampleOrder(
  tx: Prisma.TransactionClient,
  vendorId: string,
  order: DemoSampleOrderInput,
  menu: Map<string, { id: string; name: string; priceInPaise: number }>,
  createdAt: Date,
  fulfilmentType: "PICKUP" | "DELIVERY",
): Promise<void> {
  const lines = order.lines.map((l) => {
    const item = menu.get(itemKey(l.item));
    // The schema already rejected unknown items; this is the type guard.
    if (!item) throw new DemoStoreError(400, "unknown_item");
    return { item, qty: l.qty };
  });
  const { subtotalPaise, totalPaise } = computeOrderTotals(
    lines.map((l) => ({ priceInPaise: l.item.priceInPaise, qty: l.qty })),
    0,
  );
  const billNumber = await nextBillNumber(tx, vendorId, createdAt);

  const created = await tx.transaction.create({
    data: {
      vendorId,
      billNumber,
      subtotalPaise,
      totalPaise,
      ...samplePaymentFields(order, totalPaise, createdAt),
      customerName: order.customer_name,
      customerPhone: normaliseIndianMobile(order.customer_phone),
      source: "STOREFRONT",
      fulfilmentType,
      fulfilAt: order.event_date ? new Date(order.event_date) : null,
      orderToken: generateOrderToken(),
      isSample: true,
      createdAt,
      orderItems: {
        create: lines.map((l) => ({
          menuItemId: l.item.id,
          name: l.item.name,
          priceInPaise: l.item.priceInPaise,
          qty: l.qty,
          totalPaise: l.item.priceInPaise * l.qty,
        })),
      },
    },
    select: { id: true },
  });
  await tx.receipt.create({
    data: {
      transactionId: created.id,
      vendorId,
      receiptNumber: billNumber,
      publicToken: generateReceiptToken(),
      createdAt,
    },
  });
}

// ─── Read ───────────────────────────────────────────────────────────

export async function getDemoStore(externalRef: string) {
  const v = await prisma.vendor.findUnique({
    where: { demoExternalRef: externalRef },
    select: {
      id: true,
      slug: true,
      name: true,
      isDemo: true,
      createdAt: true,
      _count: { select: { menuItems: true, transactions: { where: { isSample: true } } } },
      demoHandovers: {
        where: { usedAt: null },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { expiresAt: true },
      },
    },
  });
  if (!v) return null;
  const pending = v.demoHandovers[0];
  return {
    store_id: v.id,
    external_ref: externalRef,
    slug: v.slug,
    name: v.name,
    public_url: publicStoreUrl(v.slug),
    is_demo: v.isDemo,
    created_at: v.createdAt.toISOString(),
    item_count: v._count.menuItems,
    sample_order_count: v._count.transactions,
    pending_handover: pending ? { expires_at: pending.expiresAt.toISOString() } : null,
  };
}

// ─── Delete ─────────────────────────────────────────────────────────

/** Deletes a demo store and everything under it. A claimed store is refused (409). */
export async function deleteDemoStore(externalRef: string, actor: string): Promise<void> {
  const v = await prisma.vendor.findUnique({
    where: { demoExternalRef: externalRef },
    select: { id: true, isDemo: true },
  });
  if (!v) throw new DemoStoreError(404, "not_found");
  if (!v.isDemo) throw new DemoStoreError(409, "not_a_demo_store");

  await prisma.$transaction(async (tx) => {
    // receipts.vendorId is ON DELETE RESTRICT, so a vendor with bills can't be
    // deleted in one statement: bills first (order items and receipts cascade
    // from the transaction), then the vendor. Every step is scoped to a store
    // that is still a demo, so one claimed meanwhile is left alone.
    const scope = { vendorId: v.id, vendor: { isDemo: true } };
    await tx.receipt.deleteMany({ where: scope });
    await tx.transaction.deleteMany({ where: scope });
    const res = await tx.vendor.deleteMany({ where: { id: v.id, isDemo: true } });
    if (res.count !== 1) throw new DemoStoreError(409, "not_a_demo_store");
    await tx.demoAuditLog.create({ data: { action: "delete", externalRef, vendorId: v.id, actor } });
  });
}

// ─── Handover ───────────────────────────────────────────────────────

/**
 * A one-time claim link for `email`, valid DEMO_CLAIM_TTL_DAYS. Sends nothing
 * (the admin route emails the link; the internal API leaves that to its caller)
 * and creates no account. A new invite voids the store's earlier unused ones.
 */
export async function createHandover(externalRef: string, email: string, actor: string, now: Date = new Date()) {
  const v = await prisma.vendor.findUnique({
    where: { demoExternalRef: externalRef },
    select: { id: true, isDemo: true, isActive: true, name: true },
  });
  if (!v || !v.isActive) throw new DemoStoreError(404, "not_found");
  if (!v.isDemo) throw new DemoStoreError(409, "not_a_demo_store");

  const token = randomBytes(24).toString("base64url");
  const expiresAt = new Date(now.getTime() + DEMO_CLAIM_TTL_DAYS * DAY_MS);
  await prisma.$transaction([
    prisma.demoHandover.deleteMany({ where: { vendorId: v.id, usedAt: null } }),
    prisma.demoHandover.create({ data: { vendorId: v.id, email, tokenHash: hashClaimToken(token), expiresAt } }),
    prisma.demoAuditLog.create({ data: { action: "handover", externalRef, vendorId: v.id, actor } }),
  ]);
  return { claim_url: claimUrl(token), expires_at: expiresAt.toISOString(), store_name: v.name };
}

/**
 * What the claim page shows before the prospect sets a password. null = no
 * usable invite. `hasAccount`: the invited email already signs in to AwaazOS,
 * so the page asks for that password instead of a new one. Only the token
 * holder learns it, and the token was sent to that email.
 */
export async function loadClaim(token: string, now: Date = new Date()) {
  const h = await prisma.demoHandover.findUnique({
    where: { tokenHash: hashClaimToken(token) },
    select: { email: true, usedAt: true, expiresAt: true, vendor: { select: { name: true, isDemo: true, isActive: true } } },
  });
  if (!h || h.usedAt || h.expiresAt <= now || !h.vendor.isDemo || !h.vendor.isActive) return null;
  const account = await prisma.user.findUnique({ where: { email: h.email }, select: { id: true } });
  return { email: h.email, storeName: h.vendor.name, hasAccount: account !== null };
}

export type ClaimInput = {
  token: string;
  /** Required for a new account; an existing account keeps its own name when omitted. */
  name?: string;
  /** A new account's password, or the existing account's current one. */
  password: string;
  /** What happens to the sample orders: hidden from every list, or removed. */
  sampleOrders: "archive" | "delete";
};

/**
 * The prospect takes the store: their User is created with their own password
 * (or, if the invited email already has an account, that account is used once
 * `password` matches it), they become its OWNER, the demo account leaves,
 * `isDemo` flips, the trial starts and the sample orders are archived or
 * deleted — one transaction, the token burned first so a second use fails.
 */
export async function claimDemoStore(input: ClaimInput, now: Date = new Date()): Promise<{ slug: string; email: string }> {
  const h = await prisma.demoHandover.findUnique({
    where: { tokenHash: hashClaimToken(input.token) },
    select: {
      id: true,
      email: true,
      vendorId: true,
      usedAt: true,
      expiresAt: true,
      vendor: { select: { demoExternalRef: true, isDemo: true, isActive: true } },
    },
  });
  // Re-checked atomically when the token is burned; this early answer only
  // keeps a used link from reporting "email in use".
  if (!h || h.usedAt || h.expiresAt <= now || !h.vendor.isDemo || !h.vendor.isActive) {
    throw new DemoStoreError(400, "invalid_or_expired");
  }

  const existing = await prisma.user.findUnique({
    where: { email: h.email },
    select: { id: true, name: true, passwordHash: true },
  });
  if (!existing && !input.name?.trim()) throw new DemoStoreError(400, "name_required");
  let passwordHash: string | null = null;
  if (existing) {
    // The internal demo account must never end up owning a claimed store.
    if (h.email === demoOwnerEmail()) throw new DemoStoreError(409, "email_in_use");
    // No password (an account that never set one): nothing to prove ownership with.
    if (!existing.passwordHash) throw new DemoStoreError(409, "password_not_set");
    if (!(await verifyPassword(input.password, existing.passwordHash))) {
      throw new DemoStoreError(401, "wrong_password");
    }
  } else {
    // Only a new password must meet the policy; an existing one is just checked.
    const policy = checkPasswordPolicy(input.password);
    if (!policy.ok) throw new DemoStoreError(400, "weak_password", policy.reason);
    passwordHash = await hashPassword(input.password);
  }
  const name = input.name?.trim() || existing?.name?.trim() || h.email.split("@")[0]!;

  try {
    return await prisma.$transaction(async (tx) => {
      const burned = await tx.demoHandover.updateMany({
        where: { id: h.id, usedAt: null, expiresAt: { gt: now }, vendor: { isDemo: true, isActive: true } },
        data: { usedAt: now },
      });
      if (burned.count !== 1) throw new DemoStoreError(400, "invalid_or_expired");

      // The claim page's two lines are the agreement (components/legal/SellerConsent.tsx): record it.
      const user = existing
        ? await tx.user.update({ where: { id: existing.id }, data: legalAcceptance(now), select: { id: true } })
        : await tx.user.create({ data: { email: h.email, name, passwordHash, role: "USER", ...legalAcceptance(now) } });
      const slug = await transferDemoStore(tx, {
        vendorId: h.vendorId,
        externalRef: h.vendor.demoExternalRef ?? "",
        userId: user.id,
        name,
        email: h.email,
        sampleOrders: input.sampleOrders,
        actor: "claim",
        now,
      });
      return { slug, email: h.email };
    });
  } catch (err) {
    if (isUniqueViolation(err, "email")) throw new DemoStoreError(409, "email_in_use");
    throw err;
  }
}

/**
 * The one way a demo store becomes a real one, shared by the claim link and the
 * admin's "Set up their login": `userId` becomes OWNER, the demo account leaves,
 * `isDemo` flips, the trial starts, setup restarts and the sample orders are
 * archived or deleted. Runs inside the caller's transaction; returns the slug.
 */
async function transferDemoStore(
  tx: Prisma.TransactionClient,
  t: {
    vendorId: string;
    externalRef: string;
    userId: string;
    name: string;
    email: string;
    sampleOrders: "archive" | "delete";
    actor: string;
    now: Date;
  },
): Promise<string> {
  const demoOwner = await demoOwnerId(tx);

  // Leave nothing of the demo account behind on this store.
  await tx.staffMember.deleteMany({ where: { vendorId: t.vendorId, userId: demoOwner } });
  await tx.pushSubscription.deleteMany({ where: { vendorId: t.vendorId, userId: demoOwner } });
  await tx.staffMember.create({ data: { vendorId: t.vendorId, userId: t.userId, name: t.name, role: "OWNER" } });

  // The trial starts now, unless an admin already granted free access
  // further out (/admin/vendors moves trialEndsAt); never shorten that.
  const current = await tx.vendor.findUniqueOrThrow({ where: { id: t.vendorId }, select: { trialEndsAt: true } });
  const trialEnd = new Date(t.now.getTime() + TRIAL_DAYS * DAY_MS);
  const vendor = await tx.vendor.update({
    where: { id: t.vendorId },
    data: {
      isDemo: false,
      // A claimed store never expires (store-builder demo stores carry an expiry).
      demoExpiresAt: null,
      ownerName: t.name,
      email: t.email,
      // The placeholder must not take a real buyer's money: the owner adds
      // their own UPI id in Settings before taking payments.
      upiId: null,
      // The new owner goes through setup (docs/ONBOARDING_PLAN.md, decision 3):
      // what the demo filled in shows on each step, and payment needs their own answer.
      onboardingDone: false,
      onboardingStep: null,
      trialEndsAt: current.trialEndsAt && current.trialEndsAt > trialEnd ? current.trialEndsAt : trialEnd,
    },
    select: { slug: true },
  });

  if (t.sampleOrders === "delete") {
    await tx.transaction.deleteMany({ where: { vendorId: t.vendorId, isSample: true } });
  } else {
    await tx.transaction.updateMany({
      where: { vendorId: t.vendorId, isSample: true, archivedAt: null },
      data: { archivedAt: t.now },
    });
  }
  await tx.demoHandover.deleteMany({ where: { vendorId: t.vendorId, usedAt: null } });
  await tx.demoAuditLog.create({
    data: { action: "claim", externalRef: t.externalRef, vendorId: t.vendorId, actor: t.actor },
  });
  return vendor.slug;
}

export type LoginHandoverInput = {
  name: string;
  email: string;
  /** Chosen by the admin, who passes it to the seller. Never stored or logged in clear. */
  password: string;
  sampleOrders: "archive" | "delete";
};

/**
 * The admin hands the store over with a login they set: a new account for
 * `email` with `password`, made the store's OWNER through the same transfer as
 * a claim. Only for an email with no account yet (an existing account proves
 * itself through a claim link instead, so nobody can attach a store to, or
 * learn anything about, someone else's account). Sends nothing.
 */
export async function handOverWithLogin(
  externalRef: string,
  input: LoginHandoverInput,
  actor: string,
  now: Date = new Date(),
): Promise<{ slug: string; email: string }> {
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  if (!name) throw new DemoStoreError(400, "name_required");
  if (email === demoOwnerEmail()) throw new DemoStoreError(409, "email_in_use");
  const policy = checkPasswordPolicy(input.password);
  if (!policy.ok) throw new DemoStoreError(400, "weak_password", policy.reason);

  const v = await prisma.vendor.findUnique({
    where: { demoExternalRef: externalRef },
    select: { id: true, isDemo: true, isActive: true },
  });
  if (!v || !v.isActive) throw new DemoStoreError(404, "not_found");
  if (!v.isDemo) throw new DemoStoreError(409, "not_a_demo_store");
  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
    throw new DemoStoreError(409, "email_in_use");
  }
  const passwordHash = await hashPassword(input.password);

  try {
    return await prisma.$transaction(async (tx) => {
      // Re-checked inside: a claim or a second admin may have got here first.
      const still = await tx.vendor.updateMany({
        where: { id: v.id, isDemo: true, isActive: true },
        data: { isDemo: true },
      });
      if (still.count !== 1) throw new DemoStoreError(409, "not_a_demo_store");
      const user = await tx.user.create({ data: { email, name, passwordHash, role: "USER" } });
      const slug = await transferDemoStore(tx, {
        vendorId: v.id,
        externalRef,
        userId: user.id,
        name,
        email,
        sampleOrders: input.sampleOrders,
        actor,
        now,
      });
      return { slug, email };
    });
  } catch (err) {
    if (isUniqueViolation(err, "email")) throw new DemoStoreError(409, "email_in_use");
    throw err;
  }
}

/**
 * A demo store handed to someone who proved it is theirs: a store-builder claimant
 * who verified they run the business (lib/demo-claim-verify-server.ts), or the
 * visitor who made it at /try (`keepSelfServeDemoStore`). Same transfer as a claim
 * link (archives the samples), then clears `demoExpiresAt` so the store never
 * lapses. Runs inside the caller's transaction, after it has spent the proof;
 * returns the slug.
 */
export async function claimVerifiedDemoStore(
  tx: Prisma.TransactionClient,
  t: { vendorId: string; userId: string; name: string; email: string; actor: string; now: Date },
): Promise<string> {
  const v = await tx.vendor.findUniqueOrThrow({ where: { id: t.vendorId }, select: { demoExternalRef: true } });
  const slug = await transferDemoStore(tx, {
    vendorId: t.vendorId,
    externalRef: v.demoExternalRef ?? "",
    userId: t.userId,
    name: t.name,
    email: t.email,
    sampleOrders: "archive",
    actor: t.actor,
    now: t.now,
  });
  await tx.vendor.update({ where: { id: t.vendorId }, data: { demoExpiresAt: null } });
  return slug;
}


/**
 * A live demo store made at /try that one of these creator-token hashes proves is the viewer's.
 * Keeping (below) and editing (lib/try-store-edit-server.ts) both start from it.
 */
export function keepableTryStoreWhere(slug: string, hashes: string[], now: Date) {
  return {
    slug,
    isDemo: true,
    isActive: true,
    demoExpiresAt: { gt: now },
    selfServeDemo: { is: { creatorTokenHash: { in: hashes } } },
  } satisfies Prisma.VendorWhereInput;
}

/**
 * The /try store at `slug` if the viewer (their creator-token hashes, lib/try-store-creator.ts)
 * made it and it can still be kept; else null. What the keep page shows and checks.
 */
export async function findKeepableTryStore(
  slug: string,
  creatorTokenHashes: readonly string[],
  now: Date = new Date(),
): Promise<{ id: string; slug: string; name: string; stallType: StallType } | null> {
  if (creatorTokenHashes.length === 0) return null;
  return prisma.vendor.findFirst({
    where: keepableTryStoreWhere(slug, [...creatorTokenHashes], now),
    select: { id: true, slug: true, name: true, stallType: true },
  });
}

/** Who keeps a /try store: a new account made on the spot, or the signed-in one. */
export type KeepAccount =
  | { kind: "new"; name: string; email: string; password: string }
  | { kind: "signed_in"; userId: string; name: string | null; email: string };

/**
 * "Keep this store" (docs/TRY_STORE.md, Phase 2b): the visitor who made a demo store
 * at /try takes it. The proof is the creator token: the `awz_try` cookie's tokens,
 * hashed, must match the store's `SelfServeDemo` row, so a store-builder check isn't
 * needed. A store that isn't theirs, isn't a live /try demo or has expired is one
 * answer, 404 `not_found`, like any cross-tenant miss.
 *
 * The token row is deleted first, inside the transaction, so a second keep (another
 * tab, a double tap) finds nothing. Then the same transfer as a verified claim: the
 * account becomes OWNER, the demo account leaves, `isDemo` flips, the trial starts,
 * the samples are archived and setup restarts. New accounts meet the password policy;
 * an email that already has an account is 409 `email_in_use` (sign in instead).
 */
export async function keepSelfServeDemoStore(
  input: { slug: string; creatorTokenHashes: readonly string[]; account: KeepAccount },
  now: Date = new Date(),
): Promise<{ slug: string; email: string }> {
  const hashes = [...input.creatorTokenHashes];
  const vendor = await findKeepableTryStore(input.slug, hashes, now);
  if (!vendor) throw new DemoStoreError(404, "not_found");
  const keepable = { isDemo: true, isActive: true, demoExpiresAt: { gt: now } };

  const a = input.account;
  const email = a.email.trim().toLowerCase();
  // The internal demo account must never end up owning a kept store.
  if (email === demoOwnerEmail()) throw new DemoStoreError(409, a.kind === "new" ? "email_in_use" : "not_allowed");
  let name: string;
  let passwordHash: string | null = null;
  if (a.kind === "new") {
    name = a.name.trim();
    if (!name) throw new DemoStoreError(400, "name_required");
    if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
      throw new DemoStoreError(409, "email_in_use");
    }
    const policy = checkPasswordPolicy(a.password);
    if (!policy.ok) throw new DemoStoreError(400, "weak_password", policy.reason);
    passwordHash = await hashPassword(a.password);
  } else {
    name = a.name?.trim() || email.split("@")[0]!;
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const spent = await tx.selfServeDemo.deleteMany({
        where: { vendorId: vendor.id, creatorTokenHash: { in: hashes }, vendor: keepable },
      });
      if (spent.count !== 1) throw new DemoStoreError(404, "not_found");

      const userId =
        a.kind === "signed_in"
          ? a.userId
          : (
              await tx.user.create({
                // The keep form's two ticks (KeepTryStoreForm); a signed-in keeper agreed at their own sign-up.
                data: { email, name, passwordHash, role: "USER", ...legalAcceptance(now) },
                select: { id: true },
              })
            ).id;
      const slug = await claimVerifiedDemoStore(tx, { vendorId: vendor.id, userId, name, email, actor: `try:${userId}`, now });
      return { slug, email };
    });
  } catch (err) {
    if (isUniqueViolation(err, "email")) throw new DemoStoreError(409, "email_in_use");
    throw err;
  }
}
