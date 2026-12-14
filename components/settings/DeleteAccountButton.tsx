"use client";

import { useId, useRef, useState } from "react";
import { ChevronRight, Loader2, Trash2 } from "lucide-react";

import { signOutVendor } from "@/app/(vendor)/actions/sign-out";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog";
import {
  confirmPhraseMatches,
  deletionConfirmPhrase,
  deletionSummary,
  type DeletedStore,
} from "@/lib/account-deletion";

export type DeleteAccountButtonProps = {
  /** Stores that go with this login (it is their only owner); the one on screen first. */
  stores: DeletedStore[];
  /** One of those stores pays for a plan that deletion cancels. */
  hasSubscription: boolean;
};

const ROW_CLASS =
  "flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left ring-inset transition-colors hover:bg-destructive/5 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring";

const FAILED: Record<string, string> = {
  subscription_cancel_failed:
    "We couldn't stop your plan's payments, so nothing was deleted. Try again in a minute, or contact us.",
};
const GENERIC_FAILURE = "Couldn't delete your account. Check your connection and try again.";

/**
 * Settings → Account → Delete account: the in-app way to use the DPDP right to
 * erasure. Rules in `lib/account-deletion.ts`; the work is `DELETE /api/me`.
 * The delete button stays off until the person types the store's name (or
 * "delete" when no store goes).
 */
export function DeleteAccountButton({ stores, hasSubscription }: DeleteAccountButtonProps) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const inputId = useId();
  const hintId = useId();

  const phrase = deletionConfirmPhrase(stores);
  const matches = confirmPhraseMatches(typed, phrase);

  function onOpenChange(next: boolean) {
    if (busy) return;
    setOpen(next);
    if (next) {
      setTyped("");
      setError(null);
    }
  }

  async function onDelete() {
    if (!matches || busy) return;
    setBusy(true);
    setError(null);
    let res: Response | null = null;
    try {
      res = await fetch("/api/me", { method: "DELETE", credentials: "same-origin" });
    } catch {
      res = null;
    }
    if (!res?.ok) {
      const body = res ? ((await res.json().catch(() => null)) as { error?: string } | null) : null;
      setError((body?.error && FAILED[body.error]) || GENERIC_FAILURE);
      setBusy(false);
      return;
    }
    // The account is gone; end the session cookie too. A failure here is harmless:
    // the session no longer finds a user.
    try {
      await signOutVendor();
    } catch {
      /* already signed out in effect */
    }
    // Full-page navigation: drops the service worker's cached pages for this store.
    window.location.assign("/sign-in?deleted=1");
  }

  return (
    <>
      <button type="button" onClick={() => onOpenChange(true)} className={ROW_CLASS}>
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <Trash2 className="h-5 w-5" aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1 font-semibold text-destructive">Delete account</span>
        <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>

      <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
        <ResponsiveDialogContent
          className="md:max-w-md"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            cancelRef.current?.focus();
          }}
        >
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Delete your account?</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>{deletionSummary(stores)}</ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <ResponsiveDialogBody className="space-y-3">
            {hasSubscription ? (
              <p className="text-sm text-foreground">Your plan is cancelled now, and nothing more is charged.</p>
            ) : null}
            {stores.length > 0 ? (
              <p className="text-sm text-muted-foreground">
                Need a copy of your orders and bills? Close this and tap Download my data first.
              </p>
            ) : null}
            <div className="space-y-1.5">
              <label htmlFor={inputId} className="block text-sm font-medium text-foreground">
                Type <span className="font-semibold">{phrase}</span> to confirm
              </label>
              <Input
                id={inputId}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                disabled={busy}
                aria-describedby={hintId}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void onDelete();
                  }
                }}
              />
              <p id={hintId} className="text-xs text-muted-foreground">
                Capital letters don&apos;t matter.
              </p>
            </div>
            {error ? (
              <Notice tone="danger" role="alert">
                {error}
              </Notice>
            ) : null}
          </ResponsiveDialogBody>
          <ResponsiveDialogFooter>
            <Button
              ref={cancelRef}
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="min-h-11"
              disabled={!matches || busy}
              aria-busy={busy}
              onClick={() => void onDelete()}
            >
              {busy ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
              {busy ? "Deleting…" : "Delete account"}
            </Button>
          </ResponsiveDialogFooter>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  );
}
