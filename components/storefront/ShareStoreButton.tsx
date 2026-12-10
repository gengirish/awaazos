"use client";

import { Check, Share2 } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";

// Loaded on the first tap: this button sits on pages (the setup checklist on
// /orders and /pos) whose bundle budget has no room for a dialog nobody opened.
// React.lazy rather than next/dynamic, whose loader would cost those pages too.
const StoreQrDialog = lazy(() =>
  import("@/components/storefront/StoreQrDialog").then((m) => ({ default: m.StoreQrDialog })),
);

/**
 * "Share" pill on the public storefront header. The native share sheet is the
 * primary path on Android/iOS (WhatsApp, Instagram, SMS…); browsers without it
 * copy the store link instead. Shares the canonical `/s/<slug>` URL — never the
 * current location, which may carry a hash or query. Best-effort throughout: a
 * dismissed sheet (AbortError) or a blocked clipboard is not an error.
 *
 * With `qrCard` (the store page's own Share, not an item's) the tap opens the
 * store's QR card sheet instead (StoreQrDialog): the picture with the QR, to
 * share as an image, save, or copy the link from.
 */
export function ShareStoreButton({
  vendorName,
  slug,
  path = `/s/${encodeURIComponent(slug)}`,
  text = `Order from ${vendorName} online`,
  compact = false,
  qrCard = false,
  theme,
}: {
  vendorName: string;
  slug: string;
  /** Icon only, for the sticky category bar (the label goes to `aria-label`). */
  compact?: boolean;
  /** The page to share; a community page passes `/c/<slug>`. */
  path?: string;
  text?: string;
  /** Open the store's QR card sheet instead of sharing straight away. */
  qrCard?: boolean;
  /** The store's `data-theme`, for the sheet (it is portalled outside the page). */
  theme?: string;
}) {
  const [status, setStatus] = useState<"" | "copied" | "failed">("");
  // Set on the first tap, then kept: the sheet stays mounted so it closes with
  // its animation and keeps the picture it fetched.
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [qrOpen, setQrOpen] = useState(false);

  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus(""), 2500);
    return () => clearTimeout(t);
  }, [status]);

  async function share() {
    const url = `${window.location.origin}${path}`;
    if (qrCard) {
      setQrUrl(url);
      setQrOpen(true);
      return;
    }
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: vendorName, text, url });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        // Share API present but refused (permission policy) — copy instead.
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={share}
        aria-label={
          compact ? (status === "copied" ? "Link copied" : status === "failed" ? "Couldn't copy" : "Share this store") : undefined
        }
        className={
          compact
            ? "inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full border border-border/70 text-muted-foreground transition-colors hover:border-primary/50 hover:bg-primary/10 hover:text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
            : "inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border border-border/70 bg-background/90 px-3.5 text-xs font-semibold text-foreground shadow-xs transition-colors hover:border-primary/50 hover:text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
        }
      >
        {status === "copied" ? (
          <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        ) : (
          <Share2 className="h-4 w-4 shrink-0" aria-hidden="true" />
        )}
        {compact ? null : status === "copied" ? "Link copied" : status === "failed" ? "Couldn't copy" : "Share"}
      </button>
      <span role="status" aria-live="polite" className="sr-only">
        {status === "copied" ? "Link copied" : status === "failed" ? "Couldn't copy the link" : ""}
      </span>
      {qrCard && qrUrl !== null ? (
        <Suspense fallback={null}>
          <StoreQrDialog
            open={qrOpen}
            onOpenChange={setQrOpen}
            slug={slug}
            storeName={vendorName}
            storeUrl={qrUrl}
            theme={theme}
          />
        </Suspense>
      ) : null}
    </>
  );
}
