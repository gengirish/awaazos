import { NextResponse } from "next/server";

import { adminRoute } from "@/lib/admin-api";
import { logger } from "@/lib/logger";
import { removePartnerLogin } from "@/lib/partner-login-server";
import { partnerLoginLinkSchema } from "@/lib/partner-welcome";
import { makePartnerSignInLink } from "@/lib/partner-welcome-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { id: string };

/**
 * POST /api/admin/affiliates/[id]/login `{ confirmEmail? }` — a new single-use
 * sign-in link for the partner's own page (lib/affiliate.ts rule 10), voiding any
 * earlier one. With `confirmEmail` equal to the partner's saved email it is also
 * emailed with their link and share (lib/partner-welcome.ts); otherwise the URL
 * is in this answer only. Platform SUPER_ADMIN.
 */
export const POST = adminRoute<Params>(
  "SUPER_ADMIN",
  "POST /api/admin/affiliates/[id]/login",
  async (req, { params, user }) => {
    const raw = await req.text().catch(() => "");
    let body: unknown = {};
    try {
      body = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const input = partnerLoginLinkSchema.parse(body);
    const link = await makePartnerSignInLink(params.id, input);
    logger.info(
      { adminUserId: user.id, affiliateId: params.id, emailed: link.emailed },
      "admin made partner sign-in link",
    );
    return NextResponse.json(
      { data: { url: link.url, expiresAt: link.expiresAt.toISOString(), emailed: link.emailed } },
      { status: 201 },
    );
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
