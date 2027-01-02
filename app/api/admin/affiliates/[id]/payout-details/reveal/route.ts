import { NextResponse } from "next/server";

import { adminRoute } from "@/lib/admin-api";
import { logger } from "@/lib/logger";
import { revealPartnerPayoutDetails } from "@/lib/partner-payout-details-server";
import { partnerPayoutRevealRateLimit, tooManyRequests } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { id: string };

/**
 * POST /api/admin/affiliates/[id]/payout-details/reveal — the partner's full UPI ID
 * or bank account and PAN, to make one payout (lib/partner-payout-details.ts rule 3).
 * Records who revealed them and when before answering; never logs a value. 404
 * `no_payout_details` when nothing is entered, 503 `payout_details_unavailable`
 * without the key. Platform SUPER_ADMIN; 30 an hour per admin; never cached.
 */
export const POST = adminRoute<Params>(
  "SUPER_ADMIN",
  "POST /api/admin/affiliates/[id]/payout-details/reveal",
  async (_req, { params, user }) => {
    const rl = await partnerPayoutRevealRateLimit.check(user.id);
    if (!rl.ok) return tooManyRequests(rl, "partner-payout-reveal");

    const details = await revealPartnerPayoutDetails(params.id, user.id);
    logger.info({ adminUserId: user.id, affiliateId: params.id }, "admin revealed partner payout details");
    return NextResponse.json(
      {
        data: {
          payTo: details.payTo,
          tax: details.tax,
          accountChangedAt: details.accountChangedAt?.toISOString() ?? null,
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  },
);
