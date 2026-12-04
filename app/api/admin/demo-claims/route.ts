import { NextResponse } from "next/server";

import { adminRoute } from "@/lib/admin-api";
import { listPendingInstagramClaims } from "@/lib/demo-claim-verify-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/admin/demo-claims — platform ADMIN+ (404 below). Instagram claim checks waiting for a DM. */
export const GET = adminRoute<Record<string, never>>("ADMIN", "GET /api/admin/demo-claims", async () => {
  return NextResponse.json({ data: await listPendingInstagramClaims() });
});
