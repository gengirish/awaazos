/**
 * Database side of lib/sales-earnings.ts, for /admin/earnings. Read on page
 * render only. Cross-tenant: the page must have checked the caller's role, and
 * a SALES caller passes their own id as `onlyUserId`.
 *
 * Who earns is the demo-store audit log's "create" row. Stores that signed up
 * by themselves have no such row and earn nobody anything. With no `onlyUserId`,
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
  const created = await prisma.demoAuditLog.findMany({
    where: {
      action: "create",
      vendorId: { not: null },
      actor: onlyUserId ? `${ACTOR_PREFIX}${onlyUserId}` : { startsWith: ACTOR_PREFIX },
    },
    select: { actor: true, vendorId: true },
  });

  const vendorIdsByUser = new Map<string, string[]>();
  for (const row of created) {
    const userId = row.actor.slice(ACTOR_PREFIX.length);
    vendorIdsByUser.set(userId, [...(vendorIdsByUser.get(userId) ?? []), row.vendorId!]);
  }
  const vendorIds = [...vendorIdsByUser.values()].flat();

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
