import { NextResponse } from "next/server";

import { adminRoute } from "@/lib/admin-api";
import { logger } from "@/lib/logger";
import { emailPartnerFinalStatement } from "@/lib/partner-ending-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { id: string };

/**
 * POST /api/admin/affiliates/[id]/end/email — send the final statement again
 * (lib/partner-ending.ts rule 4), with the figures recorded at the ending.
 * `{ data: { emailed, noAddress } }`; 409 `not_ended`. Platform SUPER_ADMIN.
 */
export const POST = adminRoute<Params>(
  "SUPER_ADMIN",
  "POST /api/admin/affiliates/[id]/end/email",
  async (_req, { params, user }) => {
    const { delivered, noAddress } = await emailPartnerFinalStatement(params.id);
    logger.info({ adminUserId: user.id, affiliateId: params.id, emailed: delivered, noAddress }, "admin resent final statement");
    return NextResponse.json({ data: { emailed: delivered, noAddress } });
  },
);
