"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Notice } from "@/components/ui/notice";

const ERROR_TEXT: Record<string, string> = {
  already_on: "The owner has already turned support access on. Reload the page.",
  demo_store: "This is a demo store: its owner is our own account.",
  no_owner_email: "This store has no owner with an email address to write to.",
  not_sent: "The email didn't go. Try again later, or ask the owner on WhatsApp.",
  rate_limited: "The owner was already asked twice today. Ask on WhatsApp instead.",
};

/**
 * "Ask the owner for access" on /admin/vendors and the support view
 * (lib/support-view.ts rule 7). Emails the store's owners a link to Settings →
 * Help from support through POST /api/admin/vendors/[id]/support-access-request.
 * It asks; only the owner's own tap there turns access on.
 */
export function AskSupportAccessButton({ vendorId, vendorName }: { vendorId: string; vendorName: string }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  async function send() {
    setSending(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/vendors/${encodeURIComponent(vendorId)}/support-access-request`, {
        method: "POST",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setError(ERROR_TEXT[body?.error ?? ""] ?? "Could not ask. Try again.");
        return;
      }
      setSent(true);
    } catch {
      setError("Could not ask. Check your connection and try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-2">
      <Button type="button" variant="outline" disabled={sending || sent} onClick={() => setConfirmOpen(true)}>
        {sending ? "Asking…" : "Ask the owner for access"}
      </Button>
      {error ? (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      ) : null}
      <p role="status" className="text-sm font-medium text-success empty:hidden">
        {sent ? "Asked. The owner has an email with a link to Help from support." : null}
      </p>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`Email the owner of ${vendorName}?`}
        description="We email the store's owners a link to Settings → Help from support. Nothing is turned on until an owner taps it there."
        confirmLabel="Send the email"
        destructive={false}
        onConfirm={send}
      />
    </div>
  );
}
