import { NextResponse } from "next/server";

import { adminRoute } from "@/lib/admin-api";
import { readJson } from "@/lib/internal-api";
import { logger } from "@/lib/logger";
import { partnerEndSchema } from "@/lib/partner-ending";
import { emailPartnerFinalStatement, endPartnership } from "@/lib/partner-ending-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { id: string };

/**
 * POST /api/admin/affiliates/[id]/end — `{ endedBy, reason?, confirmCode }`. Records
 * the end of the partner's arrangement (lib/partner-ending.ts): final, one per
 * partner, stops the link, snapshots the balance, then emails the final statement
 * after the commit. 201 `{ data: { endedAt, emailed, noAddress } }`; 400
 * `confirm_code_mismatch`; 409 `affiliate_already_ended`. Platform SUPER_ADMIN.
 */
export const POST = adminRoute<Params>(
  "SUPER_ADMIN",
  "POST /api/admin/affiliates/[id]/end",
  async (req, { params, user }) => {
    const input = partnerEndSchema.parse(await readJson(req));
    const { endedAt } = await endPartnership(params.id, input, user.id);
    const { delivered, noAddress } = await emailPartnerFinalStatement(params.id);
    // No reason text in the log: it is free text about a person.
    logger.info(
      { adminUserId: user.id, affiliateId: params.id, endedBy: input.endedBy, emailed: delivered, noAddress },
      "admin ended partnership",
    );
    return NextResponse.json({ data: { endedAt, emailed: delivered, noAddress } }, { status: 201 });
  },
);
