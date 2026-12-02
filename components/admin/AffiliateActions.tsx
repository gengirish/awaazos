"use client";

import { Check, Copy } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { AFFILIATE_ERROR_TEXT } from "@/lib/affiliate";

/** Copies a partner's link. */
export function CopyAffiliateLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(url);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          setCopied(false);
        }
      }}
    >
      {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
      <span aria-live="polite">{copied ? "Copied" : "Copy link"}</span>
    </Button>
  );
}

/** Stop or resume new sign-ups for a partner. Stores already brought keep earning either way. */
export function AffiliateStopToggle({ partnerId, stopped }: { partnerId: string; stopped: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(stop: boolean) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/affiliates/${partnerId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stopped: stop }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(AFFILIATE_ERROR_TEXT[body?.error ?? ""] ?? "Could not save. Try again.");
        return;
      }
      router.refresh();
    } catch {
      setError("Could not save. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      {stopped ? (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => send(false)}>
          Resume new sign-ups
        </Button>
      ) : (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setOpen(true)}>
          Stop new sign-ups
        </Button>
      )}
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Stop new sign-ups?"
        description="Sellers who sign up through this partner's link from now on won't be theirs. Stores they already brought keep earning."
        confirmLabel="Stop new sign-ups"
        destructive
        onConfirm={() => {
          setOpen(false);
          void send(true);
        }}
      />
      {error ? (
        <p role="alert" className="mt-1 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Deletes a payout recorded by mistake. */
export function DeleteAffiliatePayout({ partnerId, payoutId, label }: { partnerId: string; payoutId: string; label: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/affiliates/${partnerId}/payouts/${payoutId}`, { method: "DELETE" });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(AFFILIATE_ERROR_TEXT[body?.error ?? ""] ?? "Could not delete. Try again.");
        return;
      }
      router.refresh();
    } catch {
      setError("Could not delete. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        aria-label={`Delete payout ${label}`}
        onClick={() => setOpen(true)}
      >
        Delete
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Delete this payout?"
        description="Only for a payout recorded by mistake: its amount goes back on the partner's balance."
        confirmLabel="Delete payout"
        destructive
        onConfirm={() => {
          setOpen(false);
          void remove();
        }}
      />
      {error ? (
        <span role="alert" className="text-sm text-destructive">
          {error}
        </span>
      ) : null}
    </>
  );
}
