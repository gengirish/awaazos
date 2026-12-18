import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { KeepTryStoreForm } from "@/components/try/KeepTryStoreForm";
import { BRAND_NAME } from "@/lib/brand";
import { TRIAL_DAYS } from "@/lib/constants";
import { currentClaimant } from "@/lib/demo-claim-verify-server";
import { findKeepableTryStore } from "@/lib/demo-store";
import { storeVocabulary } from "@/lib/store-vocabulary";
import { countTryEvent } from "@/lib/try-funnel";
import { viewerCreatorHashes } from "@/lib/try-store-creator";
import { tryStoreEnabled } from "@/lib/try-store-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const metadata: Metadata = {
  title: `Keep your store — ${BRAND_NAME}`,
  robots: { index: false, follow: false },
};

/**
 * /try/keep/<slug>: "Keep this store" (docs/TRY_STORE.md, Phase 2b). Only the visitor who
 * made the store gets this page (their `awz_try` cookie, lib/try-store-creator.ts); anyone
 * else, an expired or already-kept store, or /try switched off is a 404, so the page never
 * says whose a store is. Opening it is the funnel's `claim_started`.
 */
export default async function KeepTryStorePage({ params }: { params: Promise<{ slug: string }> }) {
  if (!tryStoreEnabled()) notFound();
  const { slug } = await params;
  const store = await findKeepableTryStore(slug, await viewerCreatorHashes());
  if (!store) notFound();

  countTryEvent("claim_started");
  const claimant = await currentClaimant();
  const vocab = storeVocabulary(store.stallType);

  return (
    <div className="px-4 py-10 sm:px-6 sm:py-14">
      <div className="mx-auto max-w-md">
        <h1 className="font-display text-3xl font-bold tracking-tight text-balance text-foreground">
          Keep {store.name}
        </h1>
        <p className="mt-2 text-muted-foreground">
          It becomes your own store on {BRAND_NAME}, at the same link, and your {TRIAL_DAYS}-day free trial starts today.
          Then a few setup steps, like how buyers pay you. The sample prices in your {vocab.catalogue} stay until you
          change them.{" "}
          <Link
            href={`/try/edit/${encodeURIComponent(store.slug)}`}
            className="font-semibold text-primary underline underline-offset-4"
          >
            Change the name or prices first
          </Link>
        </p>
        <section aria-label="Keep your store" className="mt-8 rounded-lg border bg-card p-5 shadow-xs">
          <KeepTryStoreForm
            slug={store.slug}
            storeName={store.name}
            signedInAs={claimant ? { email: claimant.email } : null}
          />
        </section>
      </div>
    </div>
  );
}
