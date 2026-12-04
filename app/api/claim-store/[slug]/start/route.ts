import { NextResponse } from "next/server";
import { z } from "zod";

import { CLAIM_METHODS } from "@/lib/demo-claim-verify";
import { startClaimVerification } from "@/lib/demo-claim-verify-server";

import { claimStoreRoute } from "../../_shared";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z.object({ method: z.enum(CLAIM_METHODS) });

/**
 * POST /api/claim-store/[slug]/start — signed in. Starts a verification:
 * `whatsapp_otp` sends a 6-digit code to the store's saved WhatsApp number;
 * `instagram_code` returns a code to DM from the store's Instagram account
 * (shown once). Limited per IP, per account and per store.
 */
export const POST = claimStoreRoute<{ slug: string }>("POST /api/claim-store/[slug]/start", async (req, { params, claimant }) => {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input", issues: parsed.error.issues }, { status: 400 });
  const data = await startClaimVerification({ slug: params.slug, claimant, method: parsed.data.method });
  return NextResponse.json({ data }, { status: 201 });
});
