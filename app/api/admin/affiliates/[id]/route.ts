import { NextResponse } from "next/server";

import { adminRoute } from "@/lib/admin-api";
import { affiliateUpdateSchema } from "@/lib/affiliate";
import { updateAffiliate } from "@/lib/affiliate-server";
import { readJson } from "@/lib/internal-api";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { id: string };

/**
 * PATCH /api/admin/affiliates/[id] — any of `{ name, email, phone, sharePercent,
 * shareMonths, note, stopped }`. Platform SUPER_ADMIN. New terms apply to stores
 * that sign up from now on; `stopped: true` attributes no new sign-ups.
 */
export const PATCH = adminRoute<Params>(
  "SUPER_ADMIN",
  "PATCH /api/admin/affiliates/[id]",
  async (req, { params, user }) => {
    const input = affiliateUpdateSchema.parse(await readJson(req));
    const partner = await updateAffiliate(params.id, input);
    logger.info({ adminUserId: user.id, affiliateId: partner.id, fields: Object.keys(input) }, "admin updated partner");
    return NextResponse.json({ data: partner });
  },
);
