import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { DemoStoreError } from "@/lib/demo-store";
import { logger } from "@/lib/logger";
import { getClientIp, tooManyRequests, writeRateLimit } from "@/lib/ratelimit";
import { countTryEvent } from "@/lib/try-funnel";
import { TRY_COOKIE, TRY_STORE_NAME_MAX } from "@/lib/try-store";
import { creatorTokenHashes } from "@/lib/try-store-creator";
import { editTryStore } from "@/lib/try-store-edit-server";
import { tryStoreEnabled } from "@/lib/try-store-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z.object({
  slug: z.string().trim().min(1).max(80),
  // Screened (contact details, brands) and trimmed in editTryStore; length checked here and there.
  name: z.string().max(TRY_STORE_NAME_MAX + 20),
  // A /try store has at most 10 items; the range is checked in editTryStore (`bad_price`).
  prices: z.array(z.object({ id: z.string().min(1).max(40), rupees: z.number() })).max(30),
});

/**
 * POST /api/try-store/edit: the store name and sample prices of a store made at /try
 * (docs/TRY_STORE.md, Phase 2c). Public, behind TRY_STORE_ENABLED like the rest of /try.
 *
 * The proof is the `awz_try` cookie, as for keeping (lib/try-store-edit-server.ts): another
 * person's store, an expired or kept one, or no cookie is 404, not 403.
 *
 * 200 `{ data: { slug } }`. Errors: 400 `{ error, issues }` or `{ error: "name_required" |
 * "name_contact" | "name_brand" | "bad_price" | "unknown_item" }`, 404 `not_found`, 429.
 */
export async function POST(req: NextRequest): Promise<Response> {
  if (!tryStoreEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const rl = await writeRateLimit.check(`try-edit:${getClientIp(req)}`);
  if (!rl.ok) return tooManyRequests(rl, "try-edit");

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Invalid input", issues: parsed.error.issues }, { status: 400 });

  try {
    const saved = await editTryStore({
      ...parsed.data,
      creatorTokenHashes: creatorTokenHashes(req.cookies.get(TRY_COOKIE)?.value),
    });
    countTryEvent("edit_saved");
    // No store, name or prices in the log line.
    logger.info({ event: "try_store_edited", prices: parsed.data.prices.length });
    return NextResponse.json({ data: { slug: saved.slug } });
  } catch (err) {
    if (err instanceof DemoStoreError) return NextResponse.json({ error: err.code }, { status: err.status });
    logger.error({ event: "try_store_edit_failed", error: err instanceof Error ? err.message : "unknown" });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
