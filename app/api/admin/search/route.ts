import { NextResponse } from "next/server";

import { adminRoute } from "@/lib/admin-api";
import { adminSearchQuerySchema, adminSearchResponseSchema } from "@/lib/admin-search";
import { searchAdmin } from "@/lib/admin-search-server";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/admin/search?q= — stores and orders for the admin Ctrl/Cmd+K box (lib/admin-search.ts).
 * SUPER_ADMIN only. The query may be an email, so it is never logged; the answer is checked against
 * `adminSearchResponseSchema` and never cached.
 */
export const GET = adminRoute<Record<string, never>>("SUPER_ADMIN", "admin search", async (req) => {
  const parsed = adminSearchQuerySchema.safeParse({ q: new URL(req.url).searchParams.get("q") ?? "" });
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input", issues: parsed.error.issues }, { status: 400 });
  }
  // Our own answer failing its schema is a server bug: 500, never adminRoute's ZodError → 400.
  const body = adminSearchResponseSchema.safeParse({ data: await searchAdmin(parsed.data.q) });
  if (!body.success) {
    logger.error({ issues: body.error.issues.map((i) => i.path.join(".")) }, "admin search answer failed its schema");
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
  return NextResponse.json(body.data, { headers: { "Cache-Control": "private, no-store" } });
});
