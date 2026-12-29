import { NextResponse } from "next/server";

import { AffiliateError } from "@/lib/affiliate-server";
import { logger } from "@/lib/logger";
import { emailPartnerTermsCopy } from "@/lib/partner-terms-server";
import { partnerTermsEmailRateLimit, tooManyRequests } from "@/lib/ratelimit";
import { AuthError, requirePlatformRole } from "@/lib/rbac";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/partner/terms/email — signed in. Emails the account's partner another
 * copy of the terms they accepted (lib/partner-terms.ts rule 3), to the account's own
 * address; 3 a day. Works whether or not accepting is on, so a partner can always get
 * their copy. 404 with no partner; 409 `terms_not_accepted` before they accept.
 */
export async function POST(): Promise<Response> {
  let userId: string;
  try {
    ({
      user: { id: userId },
    } = await requirePlatformRole("USER"));
  } catch (err) {
    if (err instanceof AuthError) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    throw err;
  }

  const rl = await partnerTermsEmailRateLimit.check(userId);
  if (!rl.ok) return tooManyRequests(rl, "partner-terms-email");

  try {
    const { delivered } = await emailPartnerTermsCopy(userId);
    return NextResponse.json({ data: { emailed: delivered } });
  } catch (err) {
    if (err instanceof AffiliateError) {
      return NextResponse.json({ error: err.code, ...err.details }, { status: err.status });
    }
    logger.error(
      { route: "POST /api/partner/terms/email", error: err instanceof Error ? err.message : "unknown" },
      "partner terms email failed",
    );
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
