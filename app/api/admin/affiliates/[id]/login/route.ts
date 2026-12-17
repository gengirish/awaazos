import { NextResponse } from "next/server";

import { adminRoute } from "@/lib/admin-api";
import { logger } from "@/lib/logger";
import { createPartnerLoginLink, removePartnerLogin } from "@/lib/partner-login-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { id: string };

/**
 * POST /api/admin/affiliates/[id]/login — a new single-use sign-in link for the
 * partner's own page (lib/affiliate.ts rule 10), voiding any earlier one. The URL
 * is in this answer only: pass it to the partner yourself. Platform SUPER_ADMIN.
 */
export const POST = adminRoute<Params>(
  "SUPER_ADMIN",
  "POST /api/admin/affiliates/[id]/login",
  async (_req, { params, user }) => {
    const link = await createPartnerLoginLink(params.id);
    logger.info({ adminUserId: user.id, affiliateId: params.id }, "admin made partner sign-in link");
    return NextResponse.json({ data: { url: link.url, expiresAt: link.expiresAt.toISOString() } }, { status: 201 });
  },
);

/**
 * DELETE /api/admin/affiliates/[id]/login — the partner's account stops opening
 * /partner and any unused link dies. The account itself is kept. 409 `no_login`
 * when there is neither. Platform SUPER_ADMIN.
 */
export const DELETE = adminRoute<Params>(
  "SUPER_ADMIN",
  "DELETE /api/admin/affiliates/[id]/login",
  async (_req, { params, user }) => {
    await removePartnerLogin(params.id);
    logger.info({ adminUserId: user.id, affiliateId: params.id }, "admin removed partner login");
    return NextResponse.json({ success: true });
  },
);
