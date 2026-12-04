import { NextResponse } from "next/server";
import { z } from "zod";

import { adminRoute } from "@/lib/admin-api";
import { adminConfirmInstagramClaim } from "@/lib/demo-claim-verify-server";
import { writeRateLimit } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z.object({
  code: z.string().trim().min(1).max(20),
  /** The admin ticks that the DM came from the store's own Instagram account. */
  fromStoreAccount: z.literal(true),
});

/**
 * POST /api/admin/demo-claims/[id]/confirm — platform ADMIN+ (404 below, SALES
 * included). The admin enters the code from the DM they received from the
 * store's Instagram account; it must match this pending verification.
 */
export const POST = adminRoute<{ id: string }>("ADMIN", "POST /api/admin/demo-claims/[id]/confirm", async (req, { params, user }) => {
  const rl = await writeRateLimit.check(`demo-claims:${user.id}`);
  if (!rl.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  const body = bodySchema.parse(await req.json().catch(() => null));
  return NextResponse.json({
    data: await adminConfirmInstagramClaim({ verificationId: params.id, code: body.code, adminId: user.id }),
  });
});
