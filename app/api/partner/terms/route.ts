import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { AffiliateError } from "@/lib/affiliate-server";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { isPartnerTermsVersion, partnerTermsAccepting } from "@/lib/partner-terms";
import { acceptPartnerTerms, emailPartnerTermsCopy } from "@/lib/partner-terms-server";
import { partnerTermsRateLimit, tooManyRequests } from "@/lib/ratelimit";
import { AuthError, requirePlatformRole } from "@/lib/rbac";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z.object({ version: z.string().refine(isPartnerTermsVersion, "Expected YYYY-MM-DD") });

/**
 * POST /api/partner/terms `{ version }` — signed in. The account's partner accepts
 * the current partner terms (lib/partner-terms.ts rule 2), then we email them their
 * copy (rule 3) after the record is written; the email never decides the answer.
 * 201 first time, 200 when that version was already accepted (no second email).
 * 404 with no partner or while accepting is off (rule 4); 409 `terms_version_changed`
 * when `version` is not the current one.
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
  if (!partnerTermsAccepting(env.PARTNER_TERMS_ACCEPTING)) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  const rl = await partnerTermsRateLimit.check(userId);
  if (!rl.ok) return tooManyRequests(rl, "partner-terms");

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const { acceptance, alreadyAccepted } = await acceptPartnerTerms(userId, parsed.data.version);
    let emailed = acceptance.emailedAt !== null;
    if (!alreadyAccepted) {
      ({ delivered: emailed } = await emailPartnerTermsCopy(userId).catch(() => ({ delivered: false })));
    }
    logger.info({ route: "POST /api/partner/terms", userId, alreadyAccepted, emailed }, "partner terms accepted");
    return NextResponse.json(
      { data: { version: acceptance.version, acceptedAt: acceptance.acceptedAt.toISOString(), emailed } },
      { status: alreadyAccepted ? 200 : 201 },
    );
  } catch (err) {
    if (err instanceof AffiliateError) {
      return NextResponse.json({ error: err.code, ...err.details }, { status: err.status });
    }
    logger.error(
      { route: "POST /api/partner/terms", error: err instanceof Error ? err.message : "unknown" },
      "partner terms accept failed",
    );
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
