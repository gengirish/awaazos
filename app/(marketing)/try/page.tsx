import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { TryStoreForm } from "@/components/try/TryStoreForm";
import { BRAND_NAME } from "@/lib/brand";
import { countTryEvent } from "@/lib/try-funnel";
import { tryStoreEnabled } from "@/lib/try-store-server";

// Reads the flag at request time, and counts the visit.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const metadata: Metadata = {
  title: `Make your demo store — ${BRAND_NAME}`,
  description: "Pick what you sell, describe it in a line, and see your own online store in about a minute. No account needed.",
  // Unlinked until launch (docs/TRY_STORE.md, Phase 3): keep it out of search until then.
  robots: { index: false, follow: false },
};

/**
 * /try: "Make my demo store" (docs/TRY_STORE.md). One description → a live demo store,
 * no account. Behind TRY_STORE_ENABLED like POST /api/try-store: off → 404. Its own
 * route, so the landing page's bundle doesn't carry the form or Turnstile.
 */
export default function TryPage() {
  if (!tryStoreEnabled()) notFound();
  countTryEvent("try_page_view");

  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() || null;

  return (
    <div className="px-4 py-10 sm:px-6 sm:py-14">
      <div className="mx-auto max-w-xl">
        <h1 className="font-display text-3xl font-bold tracking-tight text-balance text-foreground sm:text-4xl">
          See your store in about a minute
        </h1>
        <p className="mt-2 text-muted-foreground">
          Tell us what you sell and we&apos;ll make a demo of your own {BRAND_NAME} store: your items, a pre-order with a
          cut-off, ready to share. No account needed.
        </p>
        <section aria-label="Make your demo store" className="mt-8 rounded-lg border bg-card p-5 shadow-xs">
          <TryStoreForm siteKey={siteKey} />
        </section>
      </div>
    </div>
  );
}
