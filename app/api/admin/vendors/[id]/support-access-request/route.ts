import { NextResponse } from "next/server";

import { logger } from "@/lib/logger";
import { supportAccessAskRateLimit, tooManyRequests } from "@/lib/ratelimit";
import { AuthError, requirePlatformRole } from "@/lib/rbac";
import { askOwnersForSupportAccess } from "@/lib/support-access-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NOT_FOUND = { error: "Not found" };
const ROUTE = "POST /api/admin/vendors/[id]/support-access-request";

/**
 * POST /api/admin/vendors/[id]/support-access-request — no body.
 *
 * Platform SUPER_ADMIN only ("Ask the owner" on /admin/vendors and on the
 * support view). Emails each active OWNER of the store a link to Settings →
 * Help from support. It asks; it never grants (lib/support-view.ts rule 7).
 * Anyone else gets the same 404 as an unknown store. 409 `already_on` while
 * access is on, `demo_store` for a demo store, `no_owner_email` without an
 * owner to write to; 503 `not_sent` when no email went; 2 a day per store.
 * Logs counts only, never an address.
 */
export async function POST(_req: Request, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  try {
    const { user } = await requirePlatformRole("SUPER_ADMIN");

    const limit = await supportAccessAskRateLimit.check(id);
    if (!limit.ok) return tooManyRequests(limit, "support-access-ask");

    const result = await askOwnersForSupportAccess(id);
    if (!result.ok) {
      if (result.error === "not_found") return NextResponse.json(NOT_FOUND, { status: 404 });
      return NextResponse.json({ error: result.error }, { status: 409 });
    }

    logger.info(
      {
        route: ROUTE,
        adminUserId: user.id,
        vendorId: id,
        owners: result.owners,
        sent: result.sent,
      },
      "support access requested",
    );
    if (result.sent === 0) return NextResponse.json({ error: "not_sent" }, { status: 503 });
    return NextResponse.json({
      data: { owners: result.owners, sent: result.sent },
    });
  } catch (err) {
    if (err instanceof AuthError) return NextResponse.json(NOT_FOUND, { status: 404 });
    logger.error(
      { route: ROUTE, error: err instanceof Error ? err.message : "unknown" },
      "support access request failed",
    );
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
