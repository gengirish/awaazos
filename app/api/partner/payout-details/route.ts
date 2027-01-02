import { NextResponse, type NextRequest } from "next/server";

import { AffiliateError } from "@/lib/affiliate-server";
import { SUPPORT_EMAIL } from "@/lib/business-contact";
import { sendPartnerPayoutDetailsEmail } from "@/lib/email";
import { logger } from "@/lib/logger";
import { payoutDetailsBodySchema, payoutDetailsChangedLines } from "@/lib/partner-payout-details";
import { savePartnerPayoutDetails } from "@/lib/partner-payout-details-server";
import { partnerPayoutDetailsRateLimit, tooManyRequests } from "@/lib/ratelimit";
import { AuthError, requirePlatformRole } from "@/lib/rbac";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * PUT /api/partner/payout-details `{ payTo?, tax? }` — signed in. The account's
 * partner saves where we pay them and / or their PAN and GSTIN
 * (lib/partner-payout-details.ts rules 1, 2, 4). Each part sent replaces that part.
 * Then, after the commit, we email the account's own address the masked values;
 * the email never decides the answer. 404 with no partner, 503
 * `payout_details_unavailable` without the key, 10 an hour. Nothing in the body is
 * ever logged, and validation issues carry messages only, never the input.
 */
export async function PUT(req: NextRequest): Promise<Response> {
  let userId: string;
  try {
    ({
      user: { id: userId },
    } = await requirePlatformRole("USER"));
  } catch (err) {
    if (err instanceof AuthError) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    throw err;
  }

  const rl = await partnerPayoutDetailsRateLimit.check(userId);
  if (!rl.ok) return tooManyRequests(rl, "partner-payout-details");

  const parsed = payoutDetailsBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => ({ path: i.path, message: i.message }));
    return NextResponse.json({ error: "Invalid input", issues }, { status: 400 });
  }

  try {
    const { view, notify } = await savePartnerPayoutDetails(userId, parsed.data);
    const lines = payoutDetailsChangedLines({
      payTo: parsed.data.payTo ? view.payTo : undefined,
      tax: parsed.data.tax ? view.tax : undefined,
      supportEmail: SUPPORT_EMAIL,
    });
    const { delivered } = await sendPartnerPayoutDetailsEmail({ to: notify.to, name: notify.name, lines }).catch(() => ({
      delivered: false,
    }));
    logger.info(
      { route: "PUT /api/partner/payout-details", userId, payTo: !!parsed.data.payTo, tax: !!parsed.data.tax, emailed: delivered },
      "partner payout details saved",
    );
    return NextResponse.json({ data: { details: view, emailed: delivered } });
  } catch (err) {
    if (err instanceof AffiliateError) {
      return NextResponse.json({ error: err.code, ...err.details }, { status: err.status });
    }
    logger.error(
      { route: "PUT /api/partner/payout-details", error: err instanceof Error ? err.name : "unknown" },
      "partner payout details save failed",
    );
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
