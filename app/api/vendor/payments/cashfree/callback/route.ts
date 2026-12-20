import { NextRequest } from "next/server";

import {
  CASHFREE_MERCHANT_ID_RE,
  CASHFREE_STATE_COOKIE,
  cashfreeConfig,
  cashfreeMerchantActive,
  exchangeCashfreeCode,
  readCashfreeState,
} from "@/lib/cashfree-oauth";
import { prisma } from "@/lib/prisma";
import { clearRazorpayIssue } from "@/lib/razorpay-issue";
import { AuthError, PlanGateError, requirePlan, requireVendorRole } from "@/lib/rbac";
import { isSecretBoxConfigured } from "@/lib/secret-box";
import { cashfreeColumnsFromTokens } from "@/lib/storefront-cashfree";
import { CLEARED_KEY_COLUMNS, CLEARED_OAUTH_COLUMNS, revokeVendorOauth } from "@/lib/storefront-razorpay";

import { backToPayments as backTo, connectReturnFrom, toSignIn } from "../_redirect";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * "Connect Cashfree", step 2: Cashfree sends the seller back here with `code`,
 * `state`, `merchant_id` and `scope` (or an error). Must be the redirect URL set
 * on the partner app.
 *
 * Order matters, as in Connect Razorpay: the state is checked against its signed
 * cookie first (HMAC, expiry, nonce); then the signed-in user must be an OWNER of
 * exactly the vendor the cookie names (a miss is the same "not found" as any
 * other); only then is the code (valid 5 minutes) exchanged and the tokens stored,
 * encrypted.
 *
 * A store takes online payment through one gateway: connecting Cashfree revokes
 * and clears Razorpay (keys or Connect). Every outcome is a redirect with a code;
 * the code, state and tokens are never logged.
 */
export async function GET(req: NextRequest) {
  const ret = connectReturnFrom(req, "cookie");
  const backToPayments = (outcome: string) => backTo(outcome, ret);
  const params = req.nextUrl.searchParams;
  const vendorId = readCashfreeState(params.get("state"), req.cookies.get(CASHFREE_STATE_COOKIE)?.value);
  if (!vendorId) return backToPayments("expired");

  const cfError = params.get("error");
  if (cfError) return backToPayments(cfError === "access_denied" ? "denied" : "error");
  const code = params.get("code");
  if (!code || code.length > 2048) return backToPayments("error");
  const merchantParam = params.get("merchant_id");
  if (merchantParam !== null && !CASHFREE_MERCHANT_ID_RE.test(merchantParam)) return backToPayments("error");

  try {
    const ctx = await requireVendorRole("OWNER", vendorId, req);
    if (ctx.vendor.id !== vendorId) return backToPayments("owner_only");
    // A demo store never connects a way to be paid (lib/demo-guard.ts): no code exchange, no write.
    if (ctx.vendor.isDemo) return backToPayments("demo_store");
    requirePlan(ctx.vendor, "STARTER");
    const cfg = cashfreeConfig();
    if (!cfg || !isSecretBoxConfigured()) return backToPayments("unavailable");

    const tokens = await exchangeCashfreeCode(cfg, code);
    // The account the seller approved is the one the tokens are for.
    if (merchantParam !== null && merchantParam !== tokens.merchantId) return backToPayments("error");

    // One gateway per store: Razorpay goes (revoked at Razorpay first, best effort).
    await revokeVendorOauth(vendorId);
    const data = {
      ...cashfreeColumnsFromTokens(vendorId, tokens, cfg.mode),
      ...CLEARED_KEY_COLUMNS,
      ...CLEARED_OAUTH_COLUMNS,
    };
    await prisma.vendorSettings.upsert({ where: { vendorId }, create: { vendorId, ...data }, update: data });
    await clearRazorpayIssue(vendorId);

    const active = await cashfreeMerchantActive(cfg, tokens.merchantId);
    console.info(JSON.stringify({ event: "cashfree_connected", vendorId, mode: cfg.mode, active }));
    return backToPayments(active === false ? "connected_inactive" : "connected");
  } catch (err) {
    if (err instanceof PlanGateError) return backToPayments("upgrade");
    if (err instanceof AuthError) return err.status === 401 ? toSignIn(ret) : backToPayments("owner_only");
    console.error(
      JSON.stringify({
        event: "cashfree_connect_callback_failed",
        vendorId,
        error: err instanceof Error ? err.name : "unknown",
        status: (err as { status?: unknown } | null)?.status ?? null,
      }),
    );
    return backToPayments("error");
  }
}
