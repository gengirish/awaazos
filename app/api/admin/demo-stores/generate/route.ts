import { NextResponse } from "next/server";

import { adminRoute } from "@/lib/admin-api";
import { readJson } from "@/lib/internal-api";
import { adminGenerateRateLimit, tooManyRequests } from "@/lib/ratelimit";
import { assertSalesMayBuild } from "@/lib/sales-scope";
import { adminGenerateRequestSchema, TRY_REFUSAL_MESSAGE, TRY_REFUSAL_STATUS, TryStoreRefusal } from "@/lib/try-store";
import { generateDemoStore } from "@/lib/try-store-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * POST /api/admin/demo-stores/generate: an outreach demo store from one description,
 * through the same generator as /try (lib/try-store-server.ts). Platform ADMIN or SALES,
 * from /admin/demo-stores/new. Not behind TRY_STORE_ENABLED: outreach uses it before the
 * public launch.
 *
 * Body `{ category, prompt, external_ref?, contact_name? }`. The store is an ordinary
 * outreach demo: in the pipeline, no expiry, counted in the person's 20-a-day limit.
 * A ref that already has a store → 409 `ref_taken` (nothing is overwritten). 201
 * `{ data: { slug, url, storeName, external_ref } }`.
 */
export const POST = adminRoute<Record<string, never>>("SALES", "POST /api/admin/demo-stores/generate", async (req, { actor, user }) => {
  const input = adminGenerateRequestSchema.parse(await readJson(req));
  if (input.external_ref) await assertSalesMayBuild(user, actor, input.external_ref);

  const rl = await adminGenerateRateLimit.check(actor);
  if (!rl.ok) return tooManyRequests(rl, "admin-demo-generate");

  try {
    const result = await generateDemoStore(
      { category: input.category, prompt: input.prompt },
      { kind: "admin", actor, externalRef: input.external_ref, contactName: input.contact_name },
    );
    return NextResponse.json(
      { data: { slug: result.slug, url: result.publicUrl, storeName: result.storeName, external_ref: result.externalRef } },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof TryStoreRefusal) {
      return NextResponse.json({ error: err.code, message: TRY_REFUSAL_MESSAGE[err.code] }, { status: TRY_REFUSAL_STATUS[err.code] });
    }
    throw err;
  }
});
