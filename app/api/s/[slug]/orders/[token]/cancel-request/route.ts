import { NextResponse } from "next/server";
import { z } from "zod";

import { BUYER_CANCEL_REASON_CODES, CANCEL_NOTE_MAX, normaliseCancelNote } from "@/lib/buyer-cancel";
import { requestCancelAsBuyer } from "@/lib/cancel-request-server";
import { demoStoreResponse } from "@/lib/demo-guard";
import { bumpOrderSignal } from "@/lib/drops-signal";
import { cancelRequestPayload, notifyVendorInBackground } from "@/lib/push";
import { getClientIp, makeLimiter, tooManyRequests } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const cancelRequestRateLimit = makeLimiter({ name: "storefront-cancel-request", windowMs: 60_000, max: 10 });

const bodySchema = z.object({
  reason: z.enum(BUYER_CANCEL_REASON_CODES),
  note: z.string().max(CANCEL_NOTE_MAX).nullish(),
});

/**
 * POST /api/s/[slug]/orders/[token]/cancel-request — the buyer asks the store to cancel an
 * order they can no longer cancel themselves (rules in lib/cancel-request.ts), once per order.
 * Public, keyed on the order token plus the storefront gate. 404 no such order, 403 demo
 * store, 409 already_requested, can_cancel (use the cancel route) or not_requestable.
 */
export async function POST(req: Request, props: { params: Promise<{ slug: string; token: string }> }) {
  const params = await props.params;
  try {
    const rl = await cancelRequestRateLimit.check(getClientIp(req));
    if (!rl.ok) return tooManyRequests(rl, "storefront-cancel-request");

    let json: unknown;
    try {
      json = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid input", issues: [] }, { status: 400 });
    }
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid input", issues: parsed.error.issues }, { status: 400 });
    }

    const r = await requestCancelAsBuyer({
      slug: params.slug,
      orderToken: params.token,
      reason: parsed.data.reason,
      note: normaliseCancelNote(parsed.data.reason, parsed.data.note),
    });
    if (!r.ok) {
      if (r.error === "demo_store") return demoStoreResponse();
      return NextResponse.json({ error: r.error }, { status: r.error === "not_found" ? 404 : 409 });
    }
    void bumpOrderSignal(r.vendorId);
    notifyVendorInBackground(r.vendorId, cancelRequestPayload({ billNumber: r.billNumber, dropId: r.dropId }));
    return NextResponse.json({ data: { requested: true } });
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "storefront_cancel_request_failed",
        slug: params.slug,
        error: err instanceof Error ? err.name : "unknown",
        code: (err as { code?: unknown } | null)?.code ?? null,
      }),
    );
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
