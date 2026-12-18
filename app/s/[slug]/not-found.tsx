import { Store } from "lucide-react";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { tryStoreEnabled } from "@/lib/try-store-server";

/**
 * 404 for the public storefront (still served with a 404 status).
 *
 * One message for every miss — unknown slug, inactive vendor, storefront not
 * published, a demo store past its expiry — because telling them apart would
 * confirm that a store exists (see the rules at the top of page.tsx). No vendor
 * data is read here. While /try is on (TRY_STORE_ENABLED), every miss also offers
 * "Make your own store", so an expired demo link still leads somewhere.
 */
export default function StorefrontNotFound() {
  const offerTry = tryStoreEnabled();
  return (
    <main
      id="main"
      className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-4 py-16 text-center"
    >
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-muted text-foreground">
        <Store className="h-6 w-6" aria-hidden="true" />
      </span>
      <h1 className="mt-4 font-display text-2xl font-bold text-foreground">This store isn&apos;t available</h1>
      <p className="mt-2 text-sm text-muted-foreground">Check the link in the seller&apos;s bio.</p>
      {offerTry && (
        <div className="mt-8 w-full border-t pt-6">
          <p className="text-sm text-muted-foreground">Sell from home?</p>
          <Link href="/try" className={buttonVariants({ className: "mt-2" })}>
            Make your own store in a minute
          </Link>
        </div>
      )}
    </main>
  );
}
