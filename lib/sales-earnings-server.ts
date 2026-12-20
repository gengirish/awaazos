/**
 * Database side of lib/sales-earnings.ts, for /admin/earnings. Read on page
 * render only. Cross-tenant: the page must have checked the caller's role, and
 * a SALES caller passes their own id as `onlyUserId`.
 *
 * Who earns is whoever built the store: the demo-store audit log's "create" row
 * with actor "admin:<User.id>" (the admin pages), or the owner of the Store
 * Builder draft the store was made from (`StoreDraft.ownerUserId`, whose create
 * row says "mcp:<keyId>" or "user:<id>"), the same rule as lib/sales-scope.ts.
 * A store counts for one person only, the audit row first. Stores that signed up
 * by themselves have neither and earn nobody anything. With no `onlyUserId`,
 * current ADMINs and SUPER_ADMINs are left out: they build stores too, but are
 * not on a share. An intern who has been removed is a USER again and stays in,
 * because their stores keep paying them.
 */
import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import {
  earningsByMonth,
  storeEarnings,
  type MonthEarnings,
  type SalesCharge,
  type StoreEarnings,
} from "@/lib/sales-earnings";

const ACTOR_PREFIX = "admin:";

export type RepStore = StoreEarnings & { vendorId: string; name: string };

export type RepEarnings = {
  userId: string;
  name: string | null;
  email: string | null;
  storesBuilt: number;
  /** Stores with at least one charge. */
  stores: RepStore[];
  months: MonthEarnings[];
  totalSharePaise: number;
};

export async function loadSalesEarnings(onlyUserId?: string): Promise<RepEarnings[]> {
  const [created, drafts] = await Promise.all([
    prisma.demoAuditLog.findMany({
      where: {
        action: "create",
        vendorId: { not: null },
        actor: onlyUserId ? `${ACTOR_PREFIX}${onlyUserId}` : { startsWith: ACTOR_PREFIX },
      },
      select: { actor: true, vendorId: true },
    }),
    prisma.storeDraft.findMany({
      where: {
        status: "COMMITTED",
        committedVendorId: { not: null },
        ...(onlyUserId ? { ownerUserId: onlyUserId } : {}),
      },
      select: { ownerUserId: true, committedVendorId: true },
    }),
  ]);

  const builtBy = builders(
    created.map((r) => ({ userId: r.actor.slice(ACTOR_PREFIX.length), vendorId: r.vendorId! })),
    drafts.map((d) => ({ userId: d.ownerUserId, vendorId: d.committedVendorId! })),
  );
  // With `onlyUserId`, a store someone else's audit row claims first is still theirs, not this user's.
  if (onlyUserId) {
    const claimedElsewhere = await prisma.demoAuditLog.findMany({
      where: {
        action: "create",
        vendorId: { in: [...builtBy.keys()] },
        actor: { startsWith: ACTOR_PREFIX, not: `${ACTOR_PREFIX}${onlyUserId}` },
      },
      select: { vendorId: true },
    });
    for (const r of claimedElsewhere) if (r.vendorId) builtBy.delete(r.vendorId);
  }

  const vendorIdsByUser = new Map<string, string[]>();
  for (const [vendorId, userId] of builtBy) {
    vendorIdsByUser.set(userId, [...(vendorIdsByUser.get(userId) ?? []), vendorId]);
  }
  const vendorIds = [...builtBy.keys()];

  const [chargesByVendor, vendors, users] = await Promise.all([
    loadChargesByVendor(vendorIds),
    prisma.vendor.findMany({ where: { id: { in: vendorIds } }, select: { id: true, name: true } }),
    prisma.user.findMany({
      where: { id: { in: [...vendorIdsByUser.keys()] } },
      select: { id: true, name: true, email: true, role: true },
    }),
  ]);

  const vendorName = new Map(vendors.map((v) => [v.id, v.name]));
  const userById = new Map(users.map((u) => [u.id, u]));

  const reps: RepEarnings[] = [];
  for (const [userId, ids] of vendorIdsByUser) {
    const user = userById.get(userId);
    if (!onlyUserId && (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN")) continue;
    const stores = ids.flatMap((vendorId): RepStore[] => {
      const earned = storeEarnings(chargesByVendor.get(vendorId) ?? []);
      return earned ? [{ ...earned, vendorId, name: vendorName.get(vendorId) ?? "Deleted store" }] : [];
    });
    const lines = stores.flatMap((s) => s.lines);
    reps.push({
      userId,
      name: user?.name ?? null,
      email: user?.email ?? null,
      storesBuilt: ids.length,
      stores,
      months: earningsByMonth(lines),
      totalSharePaise: lines.reduce((sum, l) => sum + l.sharePaise, 0),
    });
  }
  return reps.sort((a, b) => b.totalSharePaise - a.totalSharePaise);
}

type Built = { userId: string; vendorId: string };

/** vendorId → the one user it counts for: an admin-page create row wins over a draft owner. */
export function builders(fromAudit: readonly Built[], fromDrafts: readonly Built[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const b of fromAudit) if (!out.has(b.vendorId)) out.set(b.vendorId, b.userId);
  for (const b of fromDrafts) if (!out.has(b.vendorId)) out.set(b.vendorId, b.userId);
  return out;
}

/**
 * Each store's subscription charges, oldest first per store, with referral
 * free-month refunds (`ReferralCredit`) taken off the charge they refunded.
 * Shared by the intern and partner reports, and by the partner payout guard,
 * which passes its transaction (`db`) so the balance is read under its lock.
 */
export async function loadChargesByVendor(
  vendorIds: readonly string[],
  db: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<Map<string, SalesCharge[]>> {
  const chargesByVendor = new Map<string, SalesCharge[]>();
  if (vendorIds.length === 0) return chargesByVendor;
  const [events, credits] = await Promise.all([
    db.subscriptionEvent.findMany({
      where: { vendorId: { in: [...vendorIds] }, event: "subscription.charged", amountPaise: { gt: 0 } },
      select: { vendorId: true, paymentId: true, amountPaise: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    }),
    // Referral free months are refunds of a charge: what was paid back is not revenue.
    db.referralCredit.findMany({
      where: { vendorId: { in: [...vendorIds] } },
      select: { paymentId: true, refundPaise: true },
    }),
  ]);
  const refundedByPayment = new Map(credits.map((c) => [c.paymentId, c.refundPaise]));
  for (const e of events) {
    const charges = chargesByVendor.get(e.vendorId!) ?? [];
    const refunded = (e.paymentId && refundedByPayment.get(e.paymentId)) || 0;
    charges.push({ paymentId: e.paymentId, amountPaise: e.amountPaise! - refunded, at: e.createdAt });
    chargesByVendor.set(e.vendorId!, charges);
  }
  return chargesByVendor;
}
