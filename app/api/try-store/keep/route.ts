import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { currentClaimant } from "@/lib/demo-claim-verify-server";
import { DemoStoreError, keepSelfServeDemoStore, type KeepAccount } from "@/lib/demo-store";
import { DETAILS_REQUIRED_MESSAGE, TERMS_REQUIRED_MESSAGE } from "@/lib/legal-consent";
import { logger } from "@/lib/logger";
import { authRateLimit, getClientIp, tooManyRequests } from "@/lib/ratelimit";
import { TRY_COOKIE } from "@/lib/try-store";
import { creatorTokenHashes } from "@/lib/try-store-creator";
import { tryStoreEnabled } from "@/lib/try-store-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const slug = z.string().trim().min(1).max(80);

const bodySchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("new"),
    slug,
    name: z.string().trim().min(1).max(120),
    email: z.string().trim().email().max(254),
    // The policy (length, common passwords) is checked in keepSelfServeDemoStore.
    password: z.string().min(1).max(128),
    // Same rule and words as sign-up (lib/zod-auth.ts): ticked on every call, nothing stored.
    acceptedTerms: z.literal(true, { message: TERMS_REQUIRED_MESSAGE }),
    acceptedPrivacy: z.literal(true, { message: DETAILS_REQUIRED_MESSAGE }),
  }),
  z.object({ mode: z.literal("signed_in"), slug }),
]);

/**
 * POST /api/try-store/keep: "Keep this store" for a store made at /try (docs/TRY_STORE.md, Phase 2b).
 * Public (a new account is made here), behind TRY_STORE_ENABLED like the rest of /try.
 *
 * The proof is the `awz_try` cookie: its creator tokens, hashed, must match the store's
 * SelfServeDemo row (lib/demo-store.ts keepSelfServeDemoStore). Anything else — another
 * person's store, an expired or kept one, no cookie — is 404, not 403.
 *
 * - `mode: "new"`: name, email, password, both ticks (lib/legal-consent.ts) → a new account owns the
 *   store; when it agreed, and to which versions, is recorded on the user.
 * - `mode: "signed_in"`: the signed-in account owns it (401 when signed out).
 *
 * 200 `{ data: { slug } }` and the `awz_vendor` cookie, so the first screen is this store's setup.
 * Errors: 400 `{ error, issues }` or `{ error: "weak_password" | "name_required", reason? }`,
 * 401 `signed_out`, 404 `not_found`, 409 `email_in_use` | `not_allowed`, 429 at the IP limit.
 */
export async function POST(req: NextRequest): Promise<Response> {
  if (!tryStoreEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const rl = await authRateLimit.check(`try-keep:${getClientIp(req)}`);
  if (!rl.ok) return tooManyRequests(rl, "try-keep");

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Invalid input", issues: parsed.error.issues }, { status: 400 });
  const body = parsed.data;

  let account: KeepAccount;
  if (body.mode === "new") {
    account = { kind: "new", name: body.name, email: body.email, password: body.password };
  } else {
    const claimant = await currentClaimant();
    if (!claimant) return NextResponse.json({ error: "signed_out" }, { status: 401 });
    account = { kind: "signed_in", userId: claimant.id, name: claimant.name, email: claimant.email };
  }

  try {
    const kept = await keepSelfServeDemoStore({
      slug: body.slug,
      creatorTokenHashes: creatorTokenHashes(req.cookies.get(TRY_COOKIE)?.value),
      account,
    });
    // The mode only: no email, name or store in the log line.
    logger.info({ event: "try_store_kept", mode: body.mode });
    const res = NextResponse.json({ data: { slug: kept.slug } });
    res.cookies.set("awz_vendor", kept.slug, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    });
    return res;
  } catch (err) {
    if (err instanceof DemoStoreError) {
      return NextResponse.json(err.reason ? { error: err.code, reason: err.reason } : { error: err.code }, {
        status: err.status,
      });
    }
    logger.error({ event: "try_store_keep_failed", error: err instanceof Error ? err.message : "unknown" });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
