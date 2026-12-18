import { NextRequest, NextResponse } from "next/server";

import { DemoStoreError } from "@/lib/demo-store";
import { logger } from "@/lib/logger";
import { getClientIp, tooManyRequests, tryStoreRateLimit } from "@/lib/ratelimit";
import {
  addCreatorToken,
  TRY_COOKIE,
  TRY_REFUSAL_MESSAGE,
  TRY_REFUSAL_STATUS,
  tryStoreRequestSchema,
  TryStoreRefusal,
} from "@/lib/try-store";
import { countTryEvent } from "@/lib/try-funnel";
import { generateDemoStore, tryStoreEnabled, tryStoreTtlDays } from "@/lib/try-store-server";
import { TRY_TURNSTILE_ACTION } from "@/lib/try-store-shared";
import { verifyTurnstile } from "@/lib/turnstile";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// A model call, maybe a second, and two short transactions: well under a minute, with room.
export const maxDuration = 60;

/**
 * POST /api/try-store: "Make my demo store" (PRD docs/TRY_STORE.md, rules lib/try-store.ts).
 * No session. Behind TRY_STORE_ENABLED (off → 404, like a route that isn't there).
 *
 * Order of checks, cheapest first: the per-IP limit (every attempt counts), the
 * body, Turnstile, then the generator (global daily caps inside). The IP is used for
 * the limit and Turnstile only; the description is never logged or stored.
 *
 * 201 `{ data: { slug, url, storeName, expiresAt } }` and the creator token added to
 * the httpOnly `awz_try` cookie. Refusals: `{ error: <code>, message }` with 422 (too
 * vague / refused), 502 (generation failed), 503 (busy).
 */
export async function POST(req: NextRequest) {
  if (!tryStoreEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const ip = getClientIp(req);
  const rl = await tryStoreRateLimit.check(ip);
  if (!rl.ok) return tooManyRequests(rl, "try-store");

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = tryStoreRequestSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Invalid input", issues: parsed.error.issues }, { status: 400 });

  // A real attempt (inside the IP limit, a well-formed body): the funnel's "generate started".
  countTryEvent("generate_started");

  const human = await verifyTurnstile(parsed.data.turnstileToken, ip, { action: TRY_TURNSTILE_ACTION });
  if (human === "failed") return NextResponse.json({ error: "turnstile_failed" }, { status: 403 });
  if (human !== "ok") {
    // misconfigured = Cloudflare refused our secret: every visitor is turned away until it's fixed.
    if (human === "misconfigured") logger.error({ event: "try_store_turnstile", result: human });
    else logger.warn({ event: "try_store_turnstile", result: human });
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }

  try {
    const result = await generateDemoStore({ category: parsed.data.category, prompt: parsed.data.prompt }, { kind: "public" });
    const res = NextResponse.json(
      {
        data: {
          slug: result.slug,
          url: result.publicUrl,
          storeName: result.storeName,
          expiresAt: result.expiresAt?.toISOString() ?? null,
        },
      },
      { status: 201 },
    );
    res.cookies.set(TRY_COOKIE, addCreatorToken(req.cookies.get(TRY_COOKIE)?.value, result.creatorToken!), {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: tryStoreTtlDays() * 24 * 60 * 60,
    });
    return res;
  } catch (err) {
    if (err instanceof TryStoreRefusal) {
      logger.info({ event: "try_store_refused", code: err.code, reason: err.reason });
      return NextResponse.json({ error: err.code, message: TRY_REFUSAL_MESSAGE[err.code] }, { status: TRY_REFUSAL_STATUS[err.code] });
    }
    // The day's store cap across everyone (createDemoStore's count of today's audit rows).
    if (err instanceof DemoStoreError && err.status === 429) {
      logger.warn({ event: "try_store_refused", code: "busy", reason: "daily_store_cap" });
      return NextResponse.json({ error: "busy", message: TRY_REFUSAL_MESSAGE.busy }, { status: 503 });
    }
    logger.error({ event: "try_store_failed", error: err instanceof Error ? err.message : "unknown" });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
