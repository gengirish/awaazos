import { sendSupportAccessRequestEmail } from "@/lib/email";
import { prisma } from "@/lib/prisma";
import { storeVocabulary } from "@/lib/store-vocabulary";
import { appBaseUrl } from "@/lib/storefront-razorpay";
import {
  grantEndsAt,
  SUPPORT_LOG_SHOWN,
  type SupportAccessHours,
  type SupportView,
} from "@/lib/support-access";

/**
 * Database side of read-only support access. Rules in the header of
 * lib/support-access.ts; plan in docs/SUPPORT_VIEW_PLAN.md.
 *
 * Every function here is keyed on one `vendorId` the caller already resolved
 * (`requireVendorRole("OWNER")` for the seller's routes, a SUPER_ADMIN's
 * `/admin/vendors/[id]/support` for the support side). Nothing here reads a
 * buyer, an order or a menu row: that is lib/support-view-server.ts.
 */

export type SupportAccessState = {
  /** The live grant, or null when support access is off. */
  grant: { startsAt: Date; endsAt: Date } | null;
  /** Latest support views, newest first (rule 5). */
  views: { view: string; at: Date }[];
};

/** Rule 3, as a `where`: the store's grants that are live at `now`. */
function liveWhere(vendorId: string, now: Date) {
  return { vendorId, revokedAt: null, endsAt: { gt: now } };
}

/**
 * The store's live grant (latest end first), or null. Also the support side's
 * gate: a support screen calls this, then `logSupportView`, before it reads
 * any store data.
 */
export async function liveSupportGrant(vendorId: string, now: Date = new Date()) {
  return prisma.supportAccessGrant.findFirst({
    where: liveWhere(vendorId, now),
    orderBy: { endsAt: "desc" },
    select: { id: true, startsAt: true, endsAt: true },
  });
}

/** What Settings → Help from support shows. */
export async function loadSupportAccess(vendorId: string, now: Date = new Date()): Promise<SupportAccessState> {
  const [grant, logs] = await Promise.all([
    liveSupportGrant(vendorId, now),
    prisma.supportAccessLog.findMany({
      where: { vendorId },
      orderBy: { createdAt: "desc" },
      take: SUPPORT_LOG_SHOWN,
      select: { view: true, createdAt: true },
    }),
  ]);
  return {
    grant: grant ? { startsAt: grant.startsAt, endsAt: grant.endsAt } : null,
    views: logs.map((l) => ({ view: l.view, at: l.createdAt })),
  };
}

/**
 * Rule 4: turn support access on for `hours` from now. A live grant has its
 * end moved (`created: false`); otherwise a new grant starts now.
 */
export async function turnOnSupportAccess(
  vendorId: string,
  grantedByUserId: string,
  hours: SupportAccessHours,
  now: Date = new Date(),
): Promise<{ created: boolean; grant: { startsAt: Date; endsAt: Date } }> {
  const endsAt = grantEndsAt(hours, now);
  return prisma.$transaction(async (tx) => {
    const live = await tx.supportAccessGrant.findFirst({
      where: liveWhere(vendorId, now),
      orderBy: { endsAt: "desc" },
      select: { id: true },
    });
    if (live) {
      const grant = await tx.supportAccessGrant.update({
        where: { id: live.id, vendorId },
        data: { endsAt },
        select: { startsAt: true, endsAt: true },
      });
      return { created: false, grant };
    }
    const grant = await tx.supportAccessGrant.create({
      data: { vendorId, grantedByUserId, startsAt: now, endsAt },
      select: { startsAt: true, endsAt: true },
    });
    return { created: true, grant };
  });
}

/** Rule 4: turn it off now. Returns how many live grants were ended (0 = it was off). */
export async function turnOffSupportAccess(vendorId: string, now: Date = new Date()): Promise<number> {
  const res = await prisma.supportAccessGrant.updateMany({
    where: liveWhere(vendorId, now),
    data: { revokedAt: now },
  });
  return res.count;
}

/** Rule 5: one row per support screen load. Screen and time only, never what was on it. */
export async function logSupportView(
  grant: { id: string },
  vendorId: string,
  adminUserId: string,
  view: SupportView,
): Promise<void> {
  await prisma.supportAccessLog.create({ data: { grantId: grant.id, vendorId, adminUserId, view } });
}

/** Of these stores, the ones with a live grant now (one query for a page of /admin/vendors rows). */
export async function storesWithLiveGrant(vendorIds: string[], now: Date = new Date()): Promise<Set<string>> {
  if (vendorIds.length === 0) return new Set();
  const rows = await prisma.supportAccessGrant.findMany({
    where: { vendorId: { in: vendorIds }, revokedAt: null, endsAt: { gt: now } },
    select: { vendorId: true },
    distinct: ["vendorId"],
  });
  return new Set(rows.map((r) => r.vendorId));
}

export type AskForSupportAccessResult =
  | { ok: true; owners: number; sent: number }
  | { ok: false; error: "not_found" | "demo_store" | "already_on" | "no_owner_email" };

/**
 * "Ask the owner" on the support side (lib/support-view.ts rule 7): emails each
 * active OWNER of the store a link to Settings → Help from support. It asks;
 * it never creates a grant. Not for a demo store (its owner is our own
 * account) or a store whose access is already on. Never logs an address.
 */
export async function askOwnersForSupportAccess(
  vendorId: string,
  now: Date = new Date(),
): Promise<AskForSupportAccessResult> {
  const vendor = await prisma.vendor.findUnique({
    where: { id: vendorId },
    select: {
      name: true,
      stallType: true,
      isDemo: true,
      staff: {
        where: { role: "OWNER", isActive: true },
        select: { name: true, user: { select: { email: true, name: true } } },
      },
    },
  });
  if (!vendor) return { ok: false, error: "not_found" };
  if (vendor.isDemo) return { ok: false, error: "demo_store" };
  if (await liveSupportGrant(vendorId, now)) return { ok: false, error: "already_on" };

  const byEmail = new Map<string, string | null>();
  for (const s of vendor.staff) {
    const email = s.user.email.trim().toLowerCase();
    if (email && !byEmail.has(email)) byEmail.set(email, s.user.name ?? s.name ?? null);
  }
  if (byEmail.size === 0) return { ok: false, error: "no_owner_email" };

  const settingsUrl = `${appBaseUrl()}/settings/support`;
  const catalogue = storeVocabulary(vendor.stallType).catalogue;
  const results = await Promise.all(
    [...byEmail].map(([to, name]) =>
      sendSupportAccessRequestEmail({ to, name, storeName: vendor.name, catalogue, settingsUrl }),
    ),
  );
  return { ok: true, owners: byEmail.size, sent: results.filter((r) => r.delivered).length };
}
