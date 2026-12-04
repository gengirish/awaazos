import { NextResponse } from "next/server";

import { getClaimStatus } from "@/lib/demo-claim-verify-server";

import { claimStoreRoute } from "../_shared";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/claim-store/[slug] — signed in. Which verification methods this
 * store-builder demo store offers and where the caller's own latest verification
 * stands. 404 for anything that isn't a live store-builder demo store.
 */
export const GET = claimStoreRoute<{ slug: string }>("GET /api/claim-store/[slug]", async (_req, { params, claimant }) => {
  return NextResponse.json({ data: await getClaimStatus(params.slug, claimant) });
});
