"use client";

import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { RadioOption } from "@/components/ui/radio-option";
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog";
import { BUYER_CANCEL_REASONS, CANCEL_NOTE_MAX, type BuyerCancelReason } from "@/lib/buyer-cancel";

type Props = {
  slug: string;
  token: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "request" asks the store to cancel (lib/cancel-request.ts); "cancel" cancels directly. */
  mode?: "cancel" | "request";
};

/** The reason picker behind "Cancel order" (lazy-loaded by BuyerCancelButton). */
export function BuyerCancelDialog({ slug, token, open, onOpenChange, mode = "cancel" }: Props) {
  const request = mode === "request";
  const router = useRouter();
  const noteId = useId();
  const [reason, setReason] = useState<BuyerCancelReason | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!reason || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/s/${encodeURIComponent(slug)}/orders/${encodeURIComponent(token)}/${request ? "cancel-request" : "cancel"}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason, ...(reason === "other" && note.trim() ? { note: note.trim() } : {}) }),
      });
      if (res.ok) {
        onOpenChange(false);
        router.refresh();
        return;
      }
      if (res.status === 429) {
        setError("Too many tries. Wait a minute and try again.");
        return;
      }
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (request) {
        if (body?.error === "can_cancel") {
          setError("You can cancel this order yourself now.");
          router.refresh();
        } else {
          setError(
            body?.error === "already_requested"
              ? "You already asked the store about this order."
              : "This order can't be changed any more.",
          );
        }
        return;
      }
      setError(
        body?.error === "already_accepted"
          ? "The store has already accepted your order. Message them if you need to cancel."
          : "This order can't be cancelled here any more. Message the store.",
      );
    } catch {
      setError("Couldn't reach the store — check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={(o) => (busy ? undefined : onOpenChange(o))}>
      <ResponsiveDialogContent hideClose>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>{request ? "Ask the store to cancel?" : "Cancel this order?"}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            {request
              ? "The store decides. If they cancel and you paid, they refund you."
              : "The store won't make it. You can order again any time."}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody className="space-y-4">
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-semibold">{request ? "Why do you want to cancel?" : "Why are you cancelling?"}</legend>
            {BUYER_CANCEL_REASONS.map((r) => (
              <RadioOption
                key={r.code}
                name="cancel-reason"
                value={r.code}
                label={r.label}
                checked={reason === r.code}
                onChange={() => setReason(r.code)}
              />
            ))}
          </fieldset>
          {reason === "other" ? (
            <div className="space-y-1.5">
              <label htmlFor={noteId} className="text-sm font-semibold">
                Tell the store more (optional)
              </label>
              <textarea
                id={noteId}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={CANCEL_NOTE_MAX}
                rows={3}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              />
              <p className="text-right text-xs text-muted-foreground">
                {note.length}/{CANCEL_NOTE_MAX}
              </p>
            </div>
          ) : null}
          {error ? (
            <Notice tone="danger" role="alert">
              {error}
            </Notice>
          ) : null}
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter>
          <Button type="button" variant="outline" autoFocus onClick={() => onOpenChange(false)} disabled={busy}>
            Keep my order
          </Button>
          <Button
            type="button"
            variant={request ? "default" : "destructive"}
            onClick={() => void submit()}
            disabled={!reason || busy}
            aria-busy={busy}
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
            {request ? "Send request" : "Cancel order"}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
