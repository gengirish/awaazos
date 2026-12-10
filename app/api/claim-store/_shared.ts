import { NextResponse } from "next/server";

import { DemoStoreError } from "@/lib/demo-store";
import { logger } from "@/lib/logger";
import { currentClaimant, type Claimant } from "@/lib/demo-claim-verify-server";
import { getClientIp, makeLimiter, tooManyRequests } from "@/lib/ratelimit";

/** 20 claim-store calls per IP per minute, and 30 per account per hour (on top of the table-counted start limits). */
export const claimStoreIpLimit = makeLimiter({ name: "claim-store-ip", windowMs: 60_000, max: 20 });
export const claimStoreUserLimit = makeLimiter({ name: "claim-store-user", windowMs: 60 * 60_000, max: 30 });

/** DemoStoreError → its status and code (plus words when it has them); anything else → 500, logged without detail. */
export function claimStoreError(err: unknown, route: string): Response {
  if (err instanceof DemoStoreError) {
    return NextResponse.json(err.reason ? { error: err.code, reason: err.reason } : { error: err.code }, {
      status: err.status,
    });
  }
  logger.error({ route, error: err instanceof Error ? err.message : "unknown" }, "claim-store failed");
  return NextResponse.json({ error: "Internal server error" }, { status: 500 });
}

/**
 * Signed-in claim-store handler: per-IP limit, then the session (401 when signed
 * out), then a per-account limit. Every answer is JSON and never cached.
 */
export function claimStoreRoute<P>(
  route: string,
  handler: (req: Request, ctx: { params: P; claimant: Claimant }) => Promise<Response>,
) {
  return async (req: Request, routeCtx: { params: Promise<P> }): Promise<Response> => {
    const ip = await claimStoreIpLimit.check(getClientIp(req));
    if (!ip.ok) return tooManyRequests(ip, "claim-store");
    try {
      const claimant = await currentClaimant();
      if (!claimant) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      const user = await claimStoreUserLimit.check(claimant.id);
      if (!user.ok) return tooManyRequests(user, "claim-store");
      return await handler(req, { params: await routeCtx.params, claimant });
    } catch (err) {
      return claimStoreError(err, route);
    }
  };
}
