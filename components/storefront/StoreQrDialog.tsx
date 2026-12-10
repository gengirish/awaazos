"use client";

import { Check, Copy, Download, Loader2, Share2 } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog";
import { QR_CARD_SIZE, storeQrCardFileName, storeQrCardPath } from "@/lib/store-qr-card";
import { isAppleMobile } from "@/lib/upi";

/**
 * The share sheet behind a store's Share button: the store's QR card
 * (lib/store-qr-card.ts) with "Share image", "Save image" and "Copy link", like
 * an Instagram profile's QR screen.
 *
 * The card is fetched once when the sheet opens, so the tap on Share hands the
 * file to the phone's share sheet in the same gesture (iOS drops a gesture
 * across a fetch). Without file sharing (most desktops) Share sends the link.
 * Save is a `download` link, except on iPhone/iPad, where only the share sheet's
 * "Save Image" reaches Photos (as SaveQrButton does). Every step is best-effort:
 * a closed share sheet or a blocked clipboard is not an error, and a card that
 * failed to load still leaves the link to share and copy.
 *
 * Portalled outside the page's `data-theme`, so a store page passes its theme.
 */
export function StoreQrDialog({
  open,
  onOpenChange,
  slug,
  storeName,
  storeUrl,
  title = "Share this store",
  description = "Scan the QR with a phone camera to open the store. Share it, or save it to post or print.",
  theme,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  slug: string;
  storeName: string;
  /** The full link the text carries. */
  storeUrl: string;
  title?: string;
  description?: string;
  /** The store's `data-theme`, on store pages. */
  theme?: string;
}) {
  const [card, setCard] = useState<{ file: File; url: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [status, setStatus] = useState("");
  const [ios, setIos] = useState(false);

  useEffect(() => {
    setIos(isAppleMobile(navigator.userAgent, navigator.platform ?? "", navigator.maxTouchPoints ?? 0));
  }, []);

  useEffect(() => {
    if (!open || card) return;
    let cancelled = false;
    setFailed(false);
    (async () => {
      try {
        const res = await fetch(storeQrCardPath(slug));
        if (!res.ok) throw new Error(String(res.status));
        const blob = await res.blob();
        if (cancelled) return;
        const file = new File([blob], storeQrCardFileName(slug), { type: "image/png" });
        setCard({ file, url: URL.createObjectURL(blob) });
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, card, slug]);

  // The object URL lives as long as the card it shows.
  useEffect(() => {
    if (!card) return;
    return () => URL.revokeObjectURL(card.url);
  }, [card]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const text = `Order from ${storeName} online: ${storeUrl}`;
  const canShareFile = (file: File) =>
    typeof navigator.share === "function" && (!navigator.canShare || navigator.canShare({ files: [file] }));

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(storeUrl);
      setCopied(true);
      setStatus("Link copied");
    } catch {
      setStatus("Couldn't copy. Press and hold the link to copy it.");
    }
  }

  async function share() {
    setStatus("");
    try {
      if (card && canShareFile(card.file)) {
        await navigator.share({ files: [card.file], title: storeName, text });
        return;
      }
      if (typeof navigator.share === "function") {
        await navigator.share({ title: storeName, text: `Order from ${storeName} online`, url: storeUrl });
        return;
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      // Share API present but refused: copy instead.
    }
    await copyLink();
  }

  async function saveOnIos(e: React.MouseEvent<HTMLAnchorElement>) {
    if (!ios || !card || !canShareFile(card.file)) return; // let the download link run
    e.preventDefault();
    try {
      await navigator.share({ files: [card.file] });
    } catch {
      // Closing the share sheet rejects too; nothing to report.
    }
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent data-theme={theme}>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>{title}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>{description}</ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody className="space-y-4 pb-6">
          <div
            aria-busy={!card && !failed}
            // The card is 4:5 (QR_CARD_SIZE); the box keeps its shape while it loads.
            className="mx-auto flex aspect-4/5 w-full max-w-64 items-center justify-center overflow-hidden rounded-2xl bg-muted"
          >
            {card ? (
              // eslint-disable-next-line @next/next/no-img-element -- a blob URL, nothing to optimise
              <img
                src={card.url}
                alt={`QR code for ${storeName}: ${storeUrl}`}
                width={QR_CARD_SIZE.width}
                height={QR_CARD_SIZE.height}
                className="h-full w-full object-contain"
              />
            ) : failed ? null : (
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground motion-reduce:animate-none" aria-label="Making the QR card" />
            )}
          </div>
          {failed ? (
            <Notice tone="warning" role="alert">
              Couldn&rsquo;t make the QR picture. You can still share or copy the link.
            </Notice>
          ) : null}

          <p className="break-all text-center font-mono text-sm text-muted-foreground">{storeUrl}</p>

          <Button type="button" className="w-full" onClick={() => void share()} disabled={!card && !failed}>
            <Share2 aria-hidden="true" />
            {card ? "Share image" : "Share link"}
          </Button>
          <div className="grid grid-cols-2 gap-2">
            {card ? (
              <Button asChild variant="outline">
                <a href={card.url} download={card.file.name} onClick={(e) => void saveOnIos(e)}>
                  <Download aria-hidden="true" />
                  Save image
                </a>
              </Button>
            ) : (
              <Button type="button" variant="outline" disabled>
                <Download aria-hidden="true" />
                Save image
              </Button>
            )}
            <Button type="button" variant="outline" onClick={() => void copyLink()}>
              {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              {copied ? "Copied" : "Copy link"}
            </Button>
          </div>
          <p role="status" aria-live="polite" className="text-center text-sm text-muted-foreground empty:hidden">
            {status}
          </p>
        </ResponsiveDialogBody>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
