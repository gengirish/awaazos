import { NextResponse } from "next/server";

import { adminRoute } from "@/lib/admin-api";
import { affiliateCreateSchema } from "@/lib/affiliate";
import { createAffiliate } from "@/lib/affiliate-server";
import { readJson } from "@/lib/internal-api";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/admin/affiliates — `{ code, name, email?, phone?, sharePercent, shareMonths, note? }`.
 * Platform SUPER_ADMIN (it sets what we pay). `sharePercent` is text ("20");
 * `shareMonths` null = for as long as the store pays. 409 `affiliate_code_taken`.
 */
export const POST = adminRoute<Record<string, never>>(
  "SUPER_ADMIN",
  "POST /api/admin/affiliates",
  async (req, { user }) => {
    const input = affiliateCreateSchema.parse(await readJson(req));
    const partner = await createAffiliate(input, user.id);
    logger.info({ adminUserId: user.id, affiliateId: partner.id }, "admin created partner");
    return NextResponse.json({ data: partner }, { status: 201 });
  },
);
