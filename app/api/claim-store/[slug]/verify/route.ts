import { NextResponse } from "next/server";
import { z } from "zod";

import { checkClaimOtp } from "@/lib/demo-claim-verify-server";

import { claimStoreRoute } from "../../_shared";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z.object({ code: z.string().trim().min(1).max(20) });

/**
 * POST /api/claim-store/[slug]/verify — signed in. Checks the WhatsApp code the
 * caller received. Wrong codes count; the 5th wrong one locks the code (410).
 */
export const POST = claimStoreRoute<{ slug: string }>("POST /api/claim-store/[slug]/verify", async (req, { params, claimant }) => {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input", issues: parsed.error.issues }, { status: 400 });
  return NextResponse.json({ data: await checkClaimOtp({ slug: params.slug, claimant, code: parsed.data.code }) });
});
