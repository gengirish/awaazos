"use client";

import { Loader2, RotateCcw } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Notice } from "@/components/ui/notice";
import { formatINR } from "@/lib/currency";
import { onlineGatewayName, type OnlineGateway } from "@/lib/online-gateway";
import { REFUND_MANAGER_ONLY, refundFailedMessage } from "@/lib/payment-issue";

/**
 * A cancelled order the gateway paid and nobody has refunded yet (`refundLeftToSeller`):
 * the seller chose "I'll refund it myself", usually because the gateway refused. "Refund"
 * runs `refund_now` (lib/storefront-order-refund.ts), which first looks for a refund
 * already made on the gateway's dashboard and records it, so it never pays twice.
 * Rendered only while the refund is owed, so it goes once the order reads "Refunded".
 */
export function RefundDueNotice({
  gateway,
  billNumber,
  totalPaise,
  canRefund,
  busy,
  pending,
  onRefund,
}: {
  gateway?: OnlineGateway | null;
  billNumber: string;
  totalPaise: number;
  canRefund: boolean;
  busy: boolean;
  pending: boolean;
  /** Resolves to the failure reason when the gateway didn't take the refund. */
  onRefund: () => Promise<string | null>;
}) {
  const [confirm, setConfirm] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const amount = formatINR(totalPaise);
  const name = onlineGatewayName(gateway);

  return (
    <Notice icon className="mt-3" data-testid="refund-due">
      <p className="font-semibold">Not refunded yet</p>
      <p className="mt-1">
        The customer paid {amount} through {name} and hasn&apos;t got it back. Refund it here. If you already refunded
        it on your {name} dashboard, Refund finds that and doesn&apos;t pay again.
      </p>
      {failed && (
        <p role="alert" className="mt-2 font-semibold">
          {refundFailedMessage(failed, gateway)}
        </p>
      )}
      {canRefund ? (
        <Button
          type="button"
          className="mt-3 min-h-11 w-full text-sm font-semibold sm:w-auto"
          disabled={busy}
          aria-busy={pending}
          onClick={() => setConfirm(true)}
        >
          {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : <RotateCcw aria-hidden />}
          Refund {amount}
        </Button>
      ) : (
        <p className="mt-2 font-semibold">{REFUND_MANAGER_ONLY}</p>
      )}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Refund ${amount}?`}
        description={`${billNumber}. ${name} sends it back to how the customer paid, from your ${name} balance.`}
        confirmLabel={`Refund ${amount}`}
        cancelLabel="Go back"
        destructive={false}
        onConfirm={() => {
          setFailed(null);
          void onRefund().then(setFailed);
        }}
      />
    </Notice>
  );
}
