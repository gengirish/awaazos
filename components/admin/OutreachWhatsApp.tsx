"use client";

import { useId, useState } from "react";
import { Instagram, MessageCircle } from "lucide-react";

import { ReelPicker } from "@/components/admin/ReelPicker";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { instagramDmUrl } from "@/lib/instagram";
import { formatIndianMobile } from "@/lib/phone";
import { outreachWhatsappUrl, withReelLink } from "@/lib/outreach-message";
import type { PainReelLink, PainReelStore } from "@/lib/pain-reels";

const FIELD =
  "flex w-full rounded-md border border-input bg-background px-3 py-2 text-base ring-offset-background focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

type Props = {
  /** The seller's business number, E.164 or 10 digits; null → WhatsApp asks which chat. */
  phone: string | null;
  /** The message to start from; the admin can edit it before opening WhatsApp. */
  message: string;
  /** Button text, e.g. "Message on WhatsApp". */
  label: string;
  /** The admin opened WhatsApp: the pipeline records it (they may still not tap send). */
  onOpen?: () => void;
  /** Outreach to a prospect only: the Reels "Add a video" offers, and the lead's row (listed first). */
  reels?: readonly PainReelLink[];
  reelStore?: PainReelStore;
  /** The seller's stored Instagram handle: adds "Message on Instagram" (copies the text, opens their DMs). */
  instagram?: string | null;
};

/**
 * An editable WhatsApp message and a button that opens the admin's own
 * WhatsApp (wa.me) with it filled in. Nothing is sent until they tap send there.
 * With `instagram`, a second button copies the text and opens a DM with the
 * seller on Instagram (ig.me), which can't take the text in the link.
 */
export function OutreachWhatsApp({
  phone,
  message,
  label,
  onOpen,
  reels = [],
  reelStore = "kitchen",
  instagram = null,
}: Props) {
  const id = useId();
  const [text, setText] = useState(message);
  const [reelId, setReelId] = useState<string | null>(null);
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const href = outreachWhatsappUrl(text, phone);
  const igHref = instagramDmUrl(instagram);
  const shownPhone = phone ? formatIndianMobile(phone) : null;

  function openInstagram() {
    // Inside the tap, so the browser allows the clipboard write.
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(
        () => setCopied("yes"),
        () => setCopied("no"),
      );
    } else {
      setCopied("no");
    }
    onOpen?.();
  }

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Message</Label>
      <textarea
        id={id}
        className={`${FIELD} min-h-48 text-sm`}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <ReelPicker
        reels={reels}
        store={reelStore}
        value={reelId}
        onChange={(reel) => {
          setReelId(reel?.id ?? null);
          setText((t) => withReelLink(t, reel?.url ?? null));
        }}
      />
      <p className="text-xs text-muted-foreground">
        {shownPhone
          ? `Opens your WhatsApp with a chat to ${shownPhone}. Nothing is sent until you tap send.`
          : "No business number saved for this seller, so WhatsApp will ask which chat. Nothing is sent until you tap send."}
      </p>
      {href ? null : (
        <p role="alert" className="text-sm text-destructive">
          The saved number doesn&apos;t look like a valid mobile number, so WhatsApp can&apos;t open a chat.
        </p>
      )}
      {href || igHref ? (
        <div className="flex flex-wrap gap-3">
          {href ? (
            <Button asChild className="bg-success text-success-foreground hover:bg-success/90">
              <a href={href} target="_blank" rel="noopener noreferrer" onClick={onOpen}>
                <MessageCircle aria-hidden className="size-4" />
                {label}
              </a>
            </Button>
          ) : null}
          {igHref ? (
            <Button asChild variant="outline">
              <a href={igHref} target="_blank" rel="noopener noreferrer" onClick={openInstagram}>
                <Instagram aria-hidden className="size-4" />
                Message on Instagram
              </a>
            </Button>
          ) : null}
        </div>
      ) : null}
      {igHref ? (
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {copied === "yes"
            ? `Message copied. Paste it in the chat with @${instagram} and tap send.`
            : copied === "no"
              ? "Couldn't copy the message: select it above and copy it, then paste it in the Instagram chat."
              : `Instagram can't fill in the message, so this copies it and opens a chat with @${instagram} for you to paste.`}
        </p>
      ) : null}
    </div>
  );
}
