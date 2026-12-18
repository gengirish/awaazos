import Link from "next/link";

import { SUPPORT_EMAIL } from "@/lib/business-contact";

const pill =
  "inline-flex min-h-11 items-center justify-center rounded-md px-4 text-sm font-semibold outline-hidden focus-visible:ring-2 focus-visible:ring-white";

/**
 * The demo bar on a store a visitor made at /try (docs/TRY_STORE.md). A server
 * component: no JavaScript is added to the store page.
 *
 * - Its maker (their `awz_try` cookie, checked on the server) sees "Edit name and prices"
 *   (/try/edit/<slug>), "Keep this store" (/try/keep/<slug>) and "Share on WhatsApp"
 *   (/try/share/<slug>, which counts the tap and goes on to wa.me).
 * - Anyone else sees the usual demo line; while keeping is possible, a hint for a maker
 *   on another phone ("Keep it from the phone you made it on").
 * - Everyone sees "Report this store" (PRD R9): anyone can publish a demo here.
 */
export function TryStoreBanner({ slug, isCreator, canKeep }: { slug: string; isCreator: boolean; canKeep: boolean }) {
  const report = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(`Report demo store ${slug}`)}`;
  const reportLink = (
    <a href={report} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">
      Report this store
    </a>
  );

  if (isCreator) {
    return (
      <section aria-label="Your demo store" className="relative z-10 bg-awaaz-charcoal px-4 py-3 text-center text-white">
        <p className="text-sm font-semibold">This is your demo store</p>
        <p className="mt-0.5 text-xs">
          Orders are off and the prices are samples. Change them to yours, then keep the store to take real orders.
        </p>
        <div className="mt-2 flex flex-wrap justify-center gap-2">
          <Link href={`/try/edit/${encodeURIComponent(slug)}`} className={`${pill} border border-white/70 text-white`}>
            Edit name and prices
          </Link>
          <Link href={`/try/keep/${encodeURIComponent(slug)}`} className={`${pill} bg-white text-awaaz-charcoal`}>
            Keep this store
          </Link>
          <a
            href={`/try/share/${encodeURIComponent(slug)}`}
            target="_blank"
            rel="noopener noreferrer"
            className={`${pill} border border-white/70 text-white`}
          >
            Share on WhatsApp
          </a>
        </div>
        <p className="mt-1 text-xs">{reportLink}</p>
      </section>
    );
  }

  return (
    <p className="relative z-10 bg-awaaz-charcoal px-4 py-2 text-center text-xs font-medium text-white">
      This is a demo store. Ordering is off and no payment is taken.
      {canKeep ? " Made it? Keep it from the phone you made it on." : null} {reportLink}
    </p>
  );
}
