import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { AffiliateError } from "@/lib/affiliate-server";
import { logger } from "@/lib/logger";
import { redeemPartnerLinkAsUser } from "@/lib/partner-login-server";
import { authRateLimit, getClientIp, tooManyRequests } from "@/lib/ratelimit";
import { AuthError, requirePlatformRole } from "@/lib/rbac";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z.object({ token: z.string().min(16).max(256) });

/**
 * POST /api/partner-invite/accept — signed in. The current account takes a
 * partner's sign-in link and opens /partner from now on (lib/affiliate.ts rule
 * 10). 409 `account_already_partner` when it already opens another partner's page.
 */
export async function POST(req: NextRequest): Promise<Response> {
  let userId: string;
  try {
    ({
      user: { id: userId },
    } = await requirePlatformRole("USER"));
  } catch (err) {
    if (err instanceof AuthError) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    throw err;
  }

  const rl = await authRateLimit.check(`partner-invite:${getClientIp(req)}`);
  if (!rl.ok) return tooManyRequests(rl, "partner-invite");

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "invalid_or_expired" }, { status: 400 });
  }

  try {
    await redeemPartnerLinkAsUser(body.token, userId);
    logger.info({ route: "POST /api/partner-invite/accept", userId }, "partner sign-in link redeemed");
    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof AffiliateError) return NextResponse.json({ error: err.code }, { status: err.status });
    logger.error(
      { route: "POST /api/partner-invite/accept", error: err instanceof Error ? err.message : "unknown" },
      "partner link accept failed",
    );
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
