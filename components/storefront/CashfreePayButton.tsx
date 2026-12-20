"use client";

import { CreditCard, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { loadCashfreeSdk } from "@/lib/cashfree-checkout";
import {
  checkoutLoadFailedMessage,
  directPayOfferLabel,
  PAY_NOW_PARAM,
  startErrorMessage,
  startErrorOpensDirectPay,
  type DirectPayFallback,
} from "@/lib/storefront-direct-pay";

/**
 * "Pay online" for a storefront order on a Connect Cashfree store (the seller's
 * OWN Cashfree account). The twin of RazorpayPayButton:
 *
 *   1. POST …/cashfree        → server creates/reuses a Cashfree order for the exact
 *                                total; returns its payment session id and mode.
 *   2. Load Cashfree's SDK on the tap and open checkout in a modal.
 *   3. Checkout reports payment → POST …/cashfree/verify (no body: the server asks
 *                                Cashfree about the order) → router.refresh().
 *
 * The partner webhook marks the order paid on its own, so a failed step 3 points
 * the buyer at "Check for update", never at paying again. Cashfree reports a
 * failed payment and a closed window the same way, so both leave the quiet
 * "Pay by UPI instead" link rather than opening the UPI options.
 */

type StartPaymentData = {
  paymentSessionId: string;
  mode: "sandbox" | "production";
  billNumber: string;
  amountPaise: number;
};

const STILL_CONFIRMING =
  "Your payment went through. We're still confirming it — tap “Check for update” above in a minute. Please don't pay again.";

export function CashfreePayButton({
  slug,
  token,
  amountLabel,
  fallback,
  onOfferDirectPay,
  directPayOpen,
  autoStart,
}: {
  slug: string;
  token: string;
  amountLabel: string;
  fallback: DirectPayFallback;
  onOfferDirectPay: () => void;
  directPayOpen: boolean;
  autoStart: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; tone: "error" | "info" } | null>(null);
  const [closedWindow, setClosedWindow] = useState(false);
  const autoStarted = useRef(false);

  const base = `/api/s/${encodeURIComponent(slug)}/orders/${encodeURIComponent(token)}/cashfree`;

  async function confirm() {
    setMessage({ text: "Payment received — confirming with the store…", tone: "info" });
    try {
      const res = await fetch(`${base}/verify`, { method: "POST" });
      if (res.ok) {
        setMessage({ text: "Paid! Updating your order…", tone: "info" });
        router.refresh();
        return;
      }
      const verifyError = ((await res.json().catch(() => ({}))) as { error?: string }).error;
      if (res.status === 409 && verifyError === "not_awaiting_payment") {
        setMessage({
          text: "Your payment went through, but this order was closed in the meantime. Please message the store — they'll refund or confirm it.",
          tone: "error",
        });
      } else {
        setMessage({ text: STILL_CONFIRMING, tone: "info" });
      }
    } catch {
      setMessage({ text: STILL_CONFIRMING, tone: "info" });
    }
  }

  async function start() {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    setClosedWindow(false);
    try {
      const res = await fetch(base, { method: "POST" });
      const json = (await res.json().catch(() => ({}))) as { data?: StartPaymentData; error?: string };
      if (!res.ok || !json.data) {
        setMessage({
          text: startErrorMessage(json.error, fallback),
          tone: json.error === "payment_processing" ? "info" : "error",
        });
        if (startErrorOpensDirectPay(json.error)) onOfferDirectPay();
        return;
      }
      const data = json.data;

      try {
        await loadCashfreeSdk();
      } catch {
        setMessage({ text: checkoutLoadFailedMessage(fallback), tone: "error" });
        onOfferDirectPay();
        return;
      }
      const Cashfree = window.Cashfree;
      if (!Cashfree) {
        setMessage({ text: checkoutLoadFailedMessage(fallback), tone: "error" });
        onOfferDirectPay();
        return;
      }

      const result = await Cashfree({ mode: data.mode }).checkout({
        paymentSessionId: data.paymentSessionId,
        redirectTarget: "_modal",
      });
      if (result.paymentDetails) {
        await confirm();
        return;
      }
      if (result.error) {
        setClosedWindow(true);
        setMessage({
          text: "Payment not completed. No money was taken — you can try again.",
          tone: "info",
        });
      }
    } catch {
      setMessage({ text: "Couldn't reach the store — check your connection and try again.", tone: "error" });
      onOfferDirectPay();
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!autoStart || autoStarted.current) return;
    autoStarted.current = true;
    const url = new URL(window.location.href);
    url.searchParams.delete(PAY_NOW_PARAM);
    window.history.replaceState(null, "", url);
    void start();
    // Once, on arrival: `start` reads only values that are fixed for this mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const offerLabel = closedWindow && !directPayOpen && !busy ? directPayOfferLabel(fallback) : null;

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={start}
        disabled={busy}
        aria-busy={busy}
        className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary px-6 text-base font-bold text-primary-foreground shadow-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-60"
      >
        {busy ? (
          <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        ) : (
          <CreditCard className="h-5 w-5" aria-hidden="true" />
        )}
        Pay {amountLabel} online
      </button>
      <p className="text-xs text-muted-foreground">UPI, cards or netbanking · secured by Cashfree</p>
      <div aria-live="polite">
        {message ? (
          <p
            role={message.tone === "error" ? "alert" : undefined}
            className={message.tone === "error" ? "text-sm font-medium text-destructive" : "text-sm font-medium"}
          >
            {message.text}
          </p>
        ) : null}
      </div>
      {offerLabel ? (
        <button
          type="button"
          onClick={onOfferDirectPay}
          className="inline-flex min-h-11 items-center justify-center rounded-xl px-3 text-sm font-semibold text-primary underline underline-offset-4 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
        >
          {offerLabel}
        </button>
      ) : null}
    </div>
  );
}
