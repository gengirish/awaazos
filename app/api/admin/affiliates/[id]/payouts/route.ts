import { NextResponse } from "next/server";

import { adminRoute } from "@/lib/admin-api";
import { affiliatePayoutSchema } from "@/lib/affiliate";
import { recordAffiliatePayout } from "@/lib/affiliate-server";
import { readJson } from "@/lib/internal-api";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { id: string };

/**
 * POST /api/admin/affiliates/[id]/payouts — `{ grossRupees, tdsRupees?, method,
 * reference, paidOn, note? }`. Platform SUPER_ADMIN. Records money already sent
 * (lib/affiliate.ts rule 7); moves none. 400 `bad_paid_on` for a date after today.
 */
export const POST = adminRoute<Params>(
  "SUPER_ADMIN",
  "POST /api/admin/affiliates/[id]/payouts",
  async (req, { params, user }) => {
    const input = affiliatePayoutSchema.parse(await readJson(req));
    const payout = await recordAffiliatePayout(params.id, input, user.id);
    logger.info({ adminUserId: user.id, affiliateId: params.id, payoutId: payout.id }, "admin recorded partner payout");
    return NextResponse.json({ data: payout }, { status: 201 });
  },
);
