import { prisma } from "@/lib/prisma";
import {
  grantEndsAt,
  SUPPORT_LOG_SHOWN,
  type SupportAccessHours,
} from "@/lib/support-access";

/**
 * Database side of read-only support access. Rules in the header of
 * lib/support-access.ts; plan in docs/SUPPORT_VIEW_PLAN.md.
 *
 * Every function here is keyed on one `vendorId` the caller already resolved
 * (`requireVendorRole("OWNER")` for the seller's routes). Nothing here reads a
 * buyer, an order or a menu row.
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

/** The store's live grant (latest end first), or null. */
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
