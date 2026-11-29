import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { logger } from "@/lib/logger";
import { AuthError, requireVendorRole } from "@/lib/rbac";
import { SUPPORT_ACCESS_HOURS } from "@/lib/support-access";
import { loadSupportAccess, turnOffSupportAccess, turnOnSupportAccess } from "@/lib/support-access-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Settings → Help from support: the store's OWNER lets platform support look
 * at the store, read-only, for a while (rules in lib/support-access.ts, plan in
 * docs/SUPPORT_VIEW_PLAN.md).
 *
 * GET    → `{ data: { grant, views } }`
 * POST   `{ hours: 24 | 168 }` → turns it on (201) or moves the live grant's end (200)
 * DELETE → turns it off: `{ success: true }`
 *
 * OWNER only. A demo store gets 404: its owner is our own demo account, so its
 * consent would mean nothing.
 */

const turnOnSchema = z.object({
  hours: z.union([z.literal(SUPPORT_ACCESS_HOURS[0]), z.literal(SUPPORT_ACCESS_HOURS[1])]),
});

const NOT_FOUND = { error: "Not found" };

async function ownerContext(req: NextRequest) {
  return requireVendorRole("OWNER", undefined, req);
}

function withCookie(res: NextResponse, setVendorCookie: string | null): NextResponse {
  if (setVendorCookie) {
    res.cookies.set("awz_vendor", setVendorCookie, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    });
  }
  return res;
}

function failure(route: string, err: unknown): NextResponse {
  if (err instanceof AuthError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  if (err instanceof z.ZodError) {
    return NextResponse.json({ error: "Invalid input", issues: err.issues }, { status: 400 });
  }
  if (err instanceof SyntaxError) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }
  logger.error({ route, error: err instanceof Error ? err.name : "unknown" }, "support access request failed");
  return NextResponse.json({ error: "Internal server error" }, { status: 500 });
}

export async function GET(req: NextRequest) {
  try {
    const ctx = await ownerContext(req);
    if (ctx.vendor.isDemo) return NextResponse.json(NOT_FOUND, { status: 404 });
    const state = await loadSupportAccess(ctx.vendor.id);
    return withCookie(NextResponse.json({ data: state }), ctx.setVendorCookie);
  } catch (err) {
    return failure("GET /api/vendor/support-access", err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const ctx = await ownerContext(req);
    if (ctx.vendor.isDemo) return NextResponse.json(NOT_FOUND, { status: 404 });
    const { hours } = turnOnSchema.parse(await req.json());
    const { created, grant } = await turnOnSupportAccess(ctx.vendor.id, ctx.user.id, hours);
    logger.info({ event: "support_access_on", vendorId: ctx.vendor.id, hours, created }, "support access turned on");
    return withCookie(NextResponse.json({ data: { grant } }, { status: created ? 201 : 200 }), ctx.setVendorCookie);
  } catch (err) {
    return failure("POST /api/vendor/support-access", err);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const ctx = await ownerContext(req);
    if (ctx.vendor.isDemo) return NextResponse.json(NOT_FOUND, { status: 404 });
    const ended = await turnOffSupportAccess(ctx.vendor.id);
    logger.info({ event: "support_access_off", vendorId: ctx.vendor.id, ended }, "support access turned off");
    return withCookie(NextResponse.json({ success: true }), ctx.setVendorCookie);
  } catch (err) {
    return failure("DELETE /api/vendor/support-access", err);
  }
}
