import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { EditTryStoreForm } from "@/components/try/EditTryStoreForm";
import { BRAND_NAME } from "@/lib/brand";
import { paiseToRupees } from "@/lib/currency";
import { storeVocabulary } from "@/lib/store-vocabulary";
import { TRY_STORE_NAME_MAX } from "@/lib/try-store";
import { viewerCreatorHashes } from "@/lib/try-store-creator";
import { findEditableTryStore } from "@/lib/try-store-edit-server";
import { tryStoreEnabled } from "@/lib/try-store-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const metadata: Metadata = {
  title: `Edit your store — ${BRAND_NAME}`,
  robots: { index: false, follow: false },
};

/**
 * /try/edit/<slug>: the store name and sample prices of a store made at /try (docs/TRY_STORE.md,
 * Phase 2c). Like /try/keep, only the visitor who made the store gets this page (their `awz_try`
 * cookie); anyone else, an expired or kept store, or /try switched off is a 404.
 */
export default async function EditTryStorePage({ params }: { params: Promise<{ slug: string }> }) {
  if (!tryStoreEnabled()) notFound();
  const { slug } = await params;
  const store = await findEditableTryStore(slug, await viewerCreatorHashes());
  if (!store) notFound();

  const vocab = storeVocabulary(store.stallType);

  return (
    <div className="px-4 py-10 sm:px-6 sm:py-14">
      <div className="mx-auto max-w-md">
        <h1 className="font-display text-3xl font-bold tracking-tight text-balance text-foreground">
          Make it yours
        </h1>
        <p className="mt-2 text-muted-foreground">
          Change the name and prices, then see your store again. When it looks right,{" "}
          <Link href={`/try/keep/${encodeURIComponent(store.slug)}`} className="font-semibold text-primary underline underline-offset-4">
            keep it
          </Link>
          .
        </p>
        <section aria-label="Edit your store" className="mt-8 rounded-lg border bg-card p-5 shadow-xs">
          <EditTryStoreForm
            slug={store.slug}
            storeName={store.name}
            nameMax={TRY_STORE_NAME_MAX}
            itemsWord={vocab.items}
            items={store.items.map((i) => ({
              id: i.id,
              name: i.name,
              rupees: String(paiseToRupees(i.priceInPaise)),
              preorder: i.preorder,
            }))}
          />
        </section>
      </div>
    </div>
  );
}
