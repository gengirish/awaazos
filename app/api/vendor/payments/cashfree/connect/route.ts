import { NextRequest, NextResponse } from "next/server";

import {
  CASHFREE_STATE_COOKIE,
  CASHFREE_STATE_MAX_AGE_S,
  cashfreeConfig,
  createAuthLink,
  createCashfreeState,
} from "@/lib/cashfree-oauth";
import { tooManyRequests, writeRateLimit } from "@/lib/ratelimit";
import { AuthError, PlanGateError, requirePlan, requireVendorRole } from "@/lib/rbac";
import { isSecretBoxConfigured } from "@/lib/secret-box";

import { backToPayments, CASHFREE_COOKIE_PATH, CASHFREE_RETURN_COOKIE, connectReturnFrom, toSignIn } from "../_redirect";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * "Connect Cashfree", step 1: the seller's browser lands here from Settings →
 * Payments (or setup, with `?return=onboarding`). OWNER + STARTER, the same gate
 * as Connect Razorpay. We ask Cashfree for a one-hour consent link carrying a
 * random `state` and send the browser there.
 *
 * Cashfree caps `state` at 64 characters, so the vendor id and expiry ride in a
 * signed httpOnly cookie scoped to the callback, beside the same nonce
 * (lib/cashfree-oauth.ts): the flow can only finish in this browser, for this vendor.
 */
export async function GET(req: NextRequest) {
  const ret = connectReturnFrom(req, "query");
  try {
    const ctx = await requireVendorRole("OWNER", undefined, req);
    // A demo store never connects a way to be paid (lib/demo-guard.ts).
    if (ctx.vendor.isDemo) return backToPayments("demo_store", ret);
    requirePlan(ctx.vendor, "STARTER");
    const cfg = cashfreeConfig();
    if (!cfg || !isSecretBoxConfigured()) return backToPayments("unavailable", ret);

    const rl = await writeRateLimit.check(`cashfree-connect:${ctx.vendor.id}`);
    if (!rl.ok) return tooManyRequests(rl, "cashfree-connect");

    const { state, cookie } = createCashfreeState(ctx.vendor.id);
    const link = await createAuthLink(cfg, state);
    const res = NextResponse.redirect(link, 303);
    const secure = process.env.NODE_ENV === "production";
    res.cookies.set(CASHFREE_STATE_COOKIE, cookie, {
      path: CASHFREE_COOKIE_PATH,
      httpOnly: true,
      // Lax: Cashfree's redirect back is a top-level GET, which still carries it.
      sameSite: "lax",
      secure,
      maxAge: CASHFREE_STATE_MAX_AGE_S,
    });
    const returnCookie = { path: CASHFREE_COOKIE_PATH, httpOnly: true, sameSite: "lax" as const };
    if (ret) {
      res.cookies.set(CASHFREE_RETURN_COOKIE, ret, { ...returnCookie, secure, maxAge: CASHFREE_STATE_MAX_AGE_S });
    } else {
      // A Connect started from Settings must not inherit an older setup round trip.
      res.cookies.set(CASHFREE_RETURN_COOKIE, "", { ...returnCookie, maxAge: 0 });
    }
    if (ctx.setVendorCookie) {
      res.cookies.set("awz_vendor", ctx.setVendorCookie, { path: "/", httpOnly: true, sameSite: "lax", secure });
    }
    return res;
  } catch (err) {
    if (err instanceof PlanGateError) return backToPayments("upgrade", ret);
    if (err instanceof AuthError) return err.status === 401 ? toSignIn(ret) : backToPayments("owner_only", ret);
    console.error(
      JSON.stringify({
        event: "cashfree_connect_failed",
        error: err instanceof Error ? err.name : "unknown",
        status: (err as { status?: unknown } | null)?.status ?? null,
      }),
    );
    return backToPayments("error", ret);
  }
}
