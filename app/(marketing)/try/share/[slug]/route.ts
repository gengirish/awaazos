import { NextResponse, type NextRequest } from "next/server";

import { siteUrl } from "@/lib/canonical-host";
import { countTryEvent } from "@/lib/try-funnel";
import { tryStoreEnabled } from "@/lib/try-store-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A store link's shape (lib/store-handle.ts and the random-suffix slugs): checked, not looked up. */
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;

/**
 * GET /try/share/<slug>: the "Share on WhatsApp" button on a /try store (components/try/TryStoreBanner.tsx).
 * Counts `share_tapped` (lib/try-funnel.ts: an Upstash counter, no IP or store) and sends the
 * visitor on to wa.me with the store's link. No database read: the slug is only shape-checked and
 * goes into a link on our own host, so this can't point anywhere else. 404 while /try is off.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!tryStoreEnabled() || !SLUG.test(slug)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  countTryEvent("share_tapped");
  const text = `See my store: ${siteUrl(`/s/${slug}`)}`;
  return NextResponse.redirect(`https://wa.me/?text=${encodeURIComponent(text)}`, 302);
}
