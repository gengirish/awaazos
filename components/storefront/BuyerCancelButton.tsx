"use client";

import { MessageSquareWarning, XCircle } from "lucide-react";
import dynamic from "next/dynamic";
import { useState } from "react";

// The dialog (Radix, radio list, textarea) loads on the first tap, not with the page.
const BuyerCancelDialog = dynamic(() => import("./BuyerCancelDialog").then((m) => m.BuyerCancelDialog), {
  ssr: false,
});

/**
 * A quiet "Cancel order" link-style button on the buyer's order page, shown only while
 * `buyerCanCancel` holds (lib/buyer-cancel.ts). Opens the reason dialog.
 * `mode="request"` is "Ask the store to cancel" (lib/cancel-request.ts), for an order the
 * buyer can no longer cancel themselves.
 */
export function BuyerCancelButton({
  slug,
  token,
  mode = "cancel",
}: {
  slug: string;
  token: string;
  mode?: "cancel" | "request";
}) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const Icon = mode === "request" ? MessageSquareWarning : XCircle;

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
        <Icon className="h-4 w-4" aria-hidden="true" />
        {mode === "request" ? "Ask the store to cancel" : "Cancel order"}
      </button>
      {loaded ? (
        <BuyerCancelDialog slug={slug} token={token} open={open} onOpenChange={setOpen} mode={mode} />
      ) : null}
    </div>
  );
}
