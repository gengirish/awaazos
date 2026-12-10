import { NextResponse } from "next/server";

import { displayStoreName } from "@/lib/demo-store-schema";
import { loadStoreApp } from "@/lib/store-app-server";
import { storeAppPath } from "@/lib/store-app";
import { appBaseUrl } from "@/lib/storefront-razorpay";

import { renderQrCard } from "./qr-card";

/**
 * GET /s/<slug>/qr-card — the store's QR card PNG (lib/store-qr-card.ts), for
 * the share sheet's "Share image" and "Save image". Public like the store, with
 * the same gate (`loadStoreApp`: active, published, demo not expired), so a miss
 * is 404. Reads only what the store page already shows. Cached 5 minutes like
 * the link preview; drawn only when someone opens the share sheet, no timer.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const store = await loadStoreApp(slug);
  if (!store) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return renderQrCard({
    name: displayStoreName(store),
    logoUrl: store.logoUrl,
    theme: store.settings?.theme,
    storeUrl: `${appBaseUrl()}${storeAppPath(store.slug)}`,
  });
}
