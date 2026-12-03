import { NextResponse, type NextRequest } from "next/server";

import {
  AFFILIATE_COOKIE,
  AFFILIATE_COOKIE_DAYS,
  encodeViaCookie,
  parseAffiliateCode,
  safeAffiliateRedirect,
} from "@/lib/affiliate";

export const dynamic = "force-dynamic";

/**
 * GET /go/<code>[?to=/path] — a partner's link (lib/affiliate.ts rule 1). Keeps
 * the code in the `awz_via` cookie and sends the visitor to the landing page or
 * a safe path on our site. Reads no database: the code is checked at sign-up, so
 * a click never wakes Neon, and a code that doesn't exist simply attributes
 * nothing. A malformed code sets no cookie. Never cached: each visit restamps it.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code: raw } = await params;
  const target = new URL(safeAffiliateRedirect(req.nextUrl.searchParams.get("to")), req.nextUrl.origin);
  const res = NextResponse.redirect(target, 307);
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("X-Robots-Tag", "noindex");
  const code = parseAffiliateCode(raw);
  if (code) {
    res.cookies.set(AFFILIATE_COOKIE, encodeViaCookie(code, Date.now()), {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: AFFILIATE_COOKIE_DAYS * 24 * 60 * 60,
    });
  }
  return res;
}
