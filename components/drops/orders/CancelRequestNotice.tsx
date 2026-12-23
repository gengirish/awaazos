"use client";

import { Ban, Check, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { buyerCancelReasonLabel } from "@/lib/buyer-cancel";
import { REFUND_MANAGER_ONLY } from "@/lib/payment-issue";

/**
 * The buyer's "please cancel" on its order card (lib/cancel-request.ts). Two answers: Cancel order
 * (opens the card's cancel dialog, reason preset) or Keep order. Loaded on demand like
 * PaymentIssueNotice, so it stays out of the board's first load. The note is PII-grade: shown
 * to staff here only, never logged.
 */
export function CancelRequestNotice({
  reason,
  note,
  canCancel,
  needsManager,
  busy,
  keeping,
  onCancel,
  onKeep,
}: {
  reason: string | null | undefined;
  note: string | null | undefined;
  canCancel: boolean;
  /** Cancelling refunds online and this staff member can't refund: say who can. */
  needsManager: boolean;
  busy: boolean;
  keeping: boolean;
  onCancel: () => void;
  onKeep: () => void;
}) {
  const label = buyerCancelReasonLabel(reason);
  return (
    <Notice icon className="mt-3" data-testid="cancel-request">
      <p className="font-semibold">Customer asks to cancel</p>
      {label && <p className="mt-1">Reason: {label}</p>}
      {note && <p className="mt-1 whitespace-pre-wrap">&ldquo;{note}&rdquo;</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {canCancel && (
          <Button
            type="button"
            variant="outline"
            className="min-h-11 flex-1 basis-[45%] border-destructive/50 text-sm font-medium text-destructive"
            disabled={busy}
            onClick={onCancel}
          >
            <Ban aria-hidden />
            Cancel order
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          className="min-h-11 flex-1 basis-[45%] text-sm font-medium"
          disabled={busy}
          aria-busy={keeping}
          onClick={onKeep}
        >
          {keeping ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Check aria-hidden />}
          Keep order
        </Button>
      </div>
      {needsManager && <p className="mt-2 text-sm font-semibold">{REFUND_MANAGER_ONLY}</p>}
    </Notice>
  );
}
