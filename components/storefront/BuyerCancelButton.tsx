"use client";

import { XCircle } from "lucide-react";
import dynamic from "next/dynamic";
import { useState } from "react";

// The dialog (Radix, radio list, textarea) loads on the first tap, not with the page.
const BuyerCancelDialog = dynamic(() => import("./BuyerCancelDialog").then((m) => m.BuyerCancelDialog), {
  ssr: false,
});

/**
 * A quiet "Cancel order" link-style button on the buyer's order page, shown only while
 * `buyerCanCancel` holds (lib/buyer-cancel.ts). Opens the reason dialog.
 */
export function BuyerCancelButton({ slug, token }: { slug: string; token: string }) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);

  return (
    <div className="text-center">
      <button
        type="button"
        onClick={() => {
          setLoaded(true);
          setOpen(true);
        }}
        className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold text-muted-foreground underline-offset-4 hover:text-destructive hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
      >
        <XCircle className="h-4 w-4" aria-hidden="true" />
        Cancel order
      </button>
      {loaded ? <BuyerCancelDialog slug={slug} token={token} open={open} onOpenChange={setOpen} /> : null}
    </div>
  );
}
