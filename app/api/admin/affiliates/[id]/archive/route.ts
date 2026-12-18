import { NextResponse } from "next/server";

import { adminRoute } from "@/lib/admin-api";
import { setAffiliateArchived } from "@/lib/affiliate-server";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { id: string };

/**
 * POST /api/admin/affiliates/[id]/archive — archive a partner (lib/affiliate.ts
 * rule 9). 409 `affiliate_has_balance` with `{ payablePaise, heldPaise }` while
 * money is due. Platform SUPER_ADMIN. Nothing is deleted.
 */
export const POST = adminRoute<Params>(
  "SUPER_ADMIN",
  "POST /api/admin/affiliates/[id]/archive",
  async (_req, { params, user }) => {
    const partner = await setAffiliateArchived(params.id, true);
    logger.info({ adminUserId: user.id, affiliateId: partner.id }, "admin archived partner");
    return NextResponse.json({ data: partner });
  },
);

/** DELETE /api/admin/affiliates/[id]/archive — restore an archived partner. Platform SUPER_ADMIN. */
export const DELETE = adminRoute<Params>(
  "SUPER_ADMIN",
  "DELETE /api/admin/affiliates/[id]/archive",
  async (_req, { params, user }) => {
    const partner = await setAffiliateArchived(params.id, false);
    logger.info({ adminUserId: user.id, affiliateId: partner.id }, "admin restored partner");
    return NextResponse.json({ data: partner });
  },
);
