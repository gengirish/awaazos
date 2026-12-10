import { NextResponse } from "next/server";

import { completeVerifiedClaim } from "@/lib/demo-claim-verify-server";

import { claimStoreRoute } from "../../_shared";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/claim-store/[slug]/complete — signed in AND verified. Hands the store
 * to the caller (lib/demo-store.ts claimVerifiedDemoStore): they become OWNER,
 * the demo account leaves, the demo flags and placeholder UPI id clear, the trial
 * starts and the sample orders are archived. Without the caller's own unused
 * verification for this store → 403. Sets `awz_vendor` so they land in it.
 */
export const POST = claimStoreRoute<{ slug: string }>("POST /api/claim-store/[slug]/complete", async (_req, { params, claimant }) => {
  const { slug } = await completeVerifiedClaim({ slug: params.slug, claimant });
  const res = NextResponse.json({ data: { slug } });
  res.cookies.set("awz_vendor", slug, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  });
  return res;
});
