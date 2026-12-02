import { NextResponse } from "next/server";

import { adminRoute } from "@/lib/admin-api";
import { deleteAffiliatePayout } from "@/lib/affiliate-server";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { id: string; payoutId: string };

/** DELETE /api/admin/affiliates/[id]/payouts/[payoutId] — a payout recorded by mistake. Platform SUPER_ADMIN. */
export const DELETE = adminRoute<Params>(
  "SUPER_ADMIN",
  "DELETE /api/admin/affiliates/[id]/payouts/[payoutId]",
  async (_req, { params, user }) => {
    await deleteAffiliatePayout(params.id, params.payoutId);
    logger.info({ adminUserId: user.id, affiliateId: params.id, payoutId: params.payoutId }, "admin deleted partner payout");
    return NextResponse.json({ success: true });
  },
);
