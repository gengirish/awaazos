import { NextResponse, type NextRequest } from "next/server";

import { CASHFREE_STATE_COOKIE } from "@/lib/cashfree-oauth";
import { connectReturnPath, parseConnectReturn, type ConnectReturn } from "@/lib/razorpay-connect";
import { appBaseUrl } from "@/lib/storefront-razorpay";

/** Path the Connect Cashfree cookies are scoped to: only these two routes ever see them. */
export const CASHFREE_COOKIE_PATH = "/api/vendor/payments/cashfree";

/** Which page started Connect (a fixed name, never a URL), carried to the callback. */
export const CASHFREE_RETURN_COOKIE = "awz_cf_return";

export function connectReturnFrom(req: NextRequest, source: "query" | "cookie"): ConnectReturn | null {
  return parseConnectReturn(
    source === "query" ? req.nextUrl.searchParams.get("return") : req.cookies.get(CASHFREE_RETURN_COOKIE)?.value,
  );
}

/**
 * Browser-navigation answers for Connect Cashfree: a redirect back to the page that
 * started it with `?cashfree=<outcome>`, never a JSON body. Built from the env base
 * URL, never the request Host header. Clears both flow cookies.
 */
export function backToPayments(outcome: string, ret: ConnectReturn | null = null): NextResponse {
  const res = NextResponse.redirect(
    `${appBaseUrl()}${connectReturnPath(ret)}?cashfree=${encodeURIComponent(outcome)}`,
    303,
  );
  res.cookies.set(CASHFREE_STATE_COOKIE, "", { path: CASHFREE_COOKIE_PATH, maxAge: 0 });
  res.cookies.set(CASHFREE_RETURN_COOKIE, "", { path: CASHFREE_COOKIE_PATH, maxAge: 0 });
  return res;
}

export function toSignIn(ret: ConnectReturn | null = null): NextResponse {
  return NextResponse.redirect(
    `${appBaseUrl()}/sign-in?callbackUrl=${encodeURIComponent(connectReturnPath(ret))}`,
    303,
  );
}
