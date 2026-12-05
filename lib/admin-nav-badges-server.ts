/**
 * Counts on the admin sidebar. Computed only for items the role can see and cached
 * for 60 s, so a page view never adds more than one cached read (Neon can sleep).
 */
import type { UserRole } from "@prisma/client";
import { unstable_cache } from "next/cache";

import { visibleAdminNav, type AdminNavBadgeKey } from "@/lib/admin-nav";
import { listPendingInstagramClaims } from "@/lib/demo-claim-verify-server";
import { sortQueue } from "@/lib/demo-pipeline";
import { loadPipelineItems } from "@/lib/demo-pipeline-server";
import { logger } from "@/lib/logger";
import { countByBadge } from "@/lib/seller-heartbeat";
import { loadSellerHeartbeat } from "@/lib/seller-heartbeat-server";
import { demoVendorIdsBuiltBy } from "@/lib/sales-scope";

const OPTS = { revalidate: 60, tags: ["admin-nav-badges"] };

const atRiskCount = unstable_cache(
  async () => countByBadge(await loadSellerHeartbeat(new Date(), { withContacts: false })).at_risk,
  ["admin-nav-badge", "at-risk"],
  OPTS,
);

const claimsCount = unstable_cache(
  async () => (await listPendingInstagramClaims(new Date())).length,
  ["admin-nav-badge", "claims"],
  OPTS,
);

const pipelineCount = unstable_cache(
  async (scopeUserId: string | null) => {
    const now = new Date();
    const ids = scopeUserId ? await demoVendorIdsBuiltBy(`admin:${scopeUserId}`) : undefined;
    return sortQueue(await loadPipelineItems(ids, now), now).length;
  },
  ["admin-nav-badge", "pipeline"],
  OPTS,
);

export async function loadAdminNavBadges(user: {
  id: string;
  role: UserRole;
}): Promise<Partial<Record<AdminNavBadgeKey, number>>> {
  const wanted = new Set<AdminNavBadgeKey>();
  for (const g of visibleAdminNav(user.role)) for (const i of g.items) if (i.badge) wanted.add(i.badge);

  const jobs: Record<AdminNavBadgeKey, () => Promise<number>> = {
    atRisk: () => atRiskCount(),
    claims: () => claimsCount(),
    pipeline: () => pipelineCount(user.role === "SALES" ? user.id : null),
  };

  const out: Partial<Record<AdminNavBadgeKey, number>> = {};
  await Promise.all(
    [...wanted].map(async (key) => {
      try {
        out[key] = await jobs[key]();
      } catch (err) {
        logger.warn({ badge: key, err: err instanceof Error ? err.message : "unknown" }, "admin nav badge failed");
      }
    }),
  );
  return out;
}
