import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { AffiliateError } from "@/lib/affiliate-server";
import { logger } from "@/lib/logger";
import { redeemPartnerLinkAsNewUser } from "@/lib/partner-login-server";
import { checkPasswordPolicy } from "@/lib/password-strength";
import { authRateLimit, getClientIp, tooManyRequests } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z.object({
  token: z.string().min(16).max(256),
  name: z.string().trim().min(1).max(80),
  email: z.email().max(254),
  password: z.string().min(8).max(128),
  // The two ticks (lib/legal-consent.ts); when and to which versions is recorded on the user.
  acceptedTerms: z.literal(true),
  acceptedPrivacy: z.literal(true),
});

/**
 * POST /api/partner-invite — public. Redeems a partner's sign-in link
 * (lib/affiliate.ts rule 10) by creating a new account with no store and linking
 * it. The token is the credential; "no such link", "used" and "expired" are one
 * error, and a dead link never says whether an email has an account.
 */
export async function POST(req: NextRequest): Promise<Response> {
  const rl = await authRateLimit.check(`partner-invite:${getClientIp(req)}`);
  if (!rl.ok) return tooManyRequests(rl, "partner-invite");

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch (err) {
    const issues = err instanceof z.ZodError ? err.issues : undefined;
    return NextResponse.json({ error: "Invalid input", issues }, { status: 400 });
  }
  const policy = checkPasswordPolicy(body.password);
  if (!policy.ok) return NextResponse.json({ error: "weak_password", reason: policy.reason }, { status: 400 });

  try {
    const { email } = await redeemPartnerLinkAsNewUser(body);
    logger.info({ route: "POST /api/partner-invite" }, "partner sign-in link redeemed with a new account");
    return NextResponse.json({ data: { email } }, { status: 201 });
  } catch (err) {
    if (err instanceof AffiliateError) return NextResponse.json({ error: err.code }, { status: err.status });
    logger.error({ route: "POST /api/partner-invite", error: err instanceof Error ? err.message : "unknown" }, "partner link failed");
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
