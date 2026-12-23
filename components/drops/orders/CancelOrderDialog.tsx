"use client";

import { Loader2 } from "lucide-react";
import { useState } from "react";

import type { OrderActionOpts, OrderActionResult } from "@/components/drops/orders/OrderCard";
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
import { formatINR } from "@/lib/currency";
import type { BoardOrder, OrderAction } from "@/lib/drops-board";
import { onlineGatewayName } from "@/lib/online-gateway";
import { refundFailedMessage, refundTerms } from "@/lib/payment-issue";
import { sellerCancelReasonsFor, type SellerCancelReason } from "@/lib/seller-cancel";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  order: BoardOrder;
  /** Cancelling sends the money back through the store's gateway. */
  refundsOnline: boolean;
  busy: boolean;
  pendingAction: OrderAction | null;
  onAction: (orderId: string, action: OrderAction, opts?: OrderActionOpts) => Promise<OrderActionResult>;
  /** Preselected reason: "buyer_asked" when answering the buyer's cancel request. */
  initialReason?: SellerCancelReason;
};

/**
 * The seller's "Cancel this order?" (loaded on the first tap, for the /orders bundle budget).
 * The card mounts a fresh one per opening, so the reason and a refund failure start empty.
 * The reason is optional and the buyer sees it (lib/seller-cancel.ts).
 */
export function CancelOrderDialog({ open, onOpenChange, order, refundsOnline, busy, pendingAction, onAction, initialReason }: Props) {
  const [refundFailed, setRefundFailed] = useState<string | null>(null);
  const [reason, setReason] = useState<SellerCancelReason | null>(initialReason ?? null);
  const reasons = sellerCancelReasonsFor(order);
  const withReason = (opts: OrderActionOpts = {}): OrderActionOpts => (reason ? { ...opts, cancelReason: reason } : opts);

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Cancel {order.customerName?.trim() || "this"}&rsquo;s order?</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            {refundsOnline ? (
              <>
                {order.billNumber} · {formatINR(order.totalPaise)}. This refunds them through{" "}
                {onlineGatewayName(order.onlineGateway)}. {refundTerms(order.onlineGateway)} Let them know on WhatsApp.
              </>
            ) : (
              <>
                {order.billNumber} · {formatINR(order.totalPaise)}. If they paid, refund them from your UPI app. Let
                them know on WhatsApp.
              </>
            )}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody className="space-y-3">
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-semibold">Why? (optional)</legend>
            <p className="mb-2 text-xs text-muted-foreground">The customer sees this on their order page.</p>
            {reasons.map((r) => (
              <RadioOption
                key={r.code}
                name={`cancel-reason-${order.id}`}
                value={r.code}
                label={r.label}
                checked={reason === r.code}
                onChange={() => setReason(r.code)}
              />
            ))}
          </fieldset>
          {refundsOnline && refundFailed && (
            <Notice tone="danger" role="alert">
              <p className="font-medium">{refundFailedMessage(refundFailed, order.onlineGateway)}</p>
              <p className="mt-1">
                If you cancel anyway, the customer gets nothing back until you refund them from your{" "}
                {onlineGatewayName(order.onlineGateway)} dashboard.
              </p>
            </Notice>
          )}
          {order.paymentStatus === "PAID" && !refundsOnline && (
            <p className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm font-medium">
              This order is marked paid. Cancelling removes {formatINR(order.totalPaise)} from your sales; you must
              refund the buyer yourself.
            </p>
          )}
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter>
          <Button type="button" variant="outline" className="min-h-11" onClick={() => onOpenChange(false)}>
            Keep order
          </Button>
          {refundsOnline ? (
            <>
              {refundFailed && (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  disabled={busy}
                  onClick={() => {
                    onOpenChange(false);
                    void onAction(order.id, "cancel", withReason({ refund: "manual" }));
                  }}
                >
                  Cancel anyway, I&rsquo;ll refund from {onlineGatewayName(order.onlineGateway)}
                </Button>
              )}
              <Button
                type="button"
                variant="destructive"
                className="min-h-11"
                disabled={busy}
                aria-busy={pendingAction === "cancel"}
                onClick={async () => {
                  setRefundFailed(null);
                  const result = await onAction(order.id, "cancel", withReason({ refund: "razorpay" }));
                  if (result.refundFailed) setRefundFailed(result.refundFailed);
                  else onOpenChange(false);
                }}
              >
                {pendingAction === "cancel" && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />}
                Cancel and refund {formatINR(order.totalPaise)}
              </Button>
            </>
          ) : (
            <Button
              type="button"
              variant="destructive"
              className="min-h-11"
              onClick={() => {
                onOpenChange(false);
                void onAction(order.id, "cancel", withReason());
              }}
            >
              Yes, cancel order
            </Button>
          )}
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
