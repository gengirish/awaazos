"use client";

import { Check, Lock } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { lastPaymentMethodBlockersFrom, lastPaymentMethodMessage } from "@/components/settings/LastPaymentMethodNotice";
import { BRAND_NAME } from "@/lib/brand";
import { cashfreeConnectHref, cashfreeOutcomeMessage } from "@/lib/cashfree-connect";
import type { StoreKind } from "@/lib/store-vocabulary";

/**
 * "Connect Cashfree": the seller links HER OWN Cashfree account through our
 * Cashfree partner app (OAuth), so buyers pay online and the order is marked paid
 * by itself. Money settles into her Cashfree account; we never hold it.
 *
 * One online gateway per store: connecting Cashfree disconnects Razorpay (and the
 * other way round), so the button asks first when Razorpay is set up. Nothing
 * secret reaches this component: only the merchant id and the mode.
 */
export type CashfreeConnectClientProps = {
  storeKind: StoreKind;
  connected: boolean;
  merchantId: string | null;
  mode: "sandbox" | "production" | null;
  /** The 90-day refresh token ran out, or the link was made in the other mode: online pay is off. */
  needsReconnect: boolean;
  /** The partner app is configured on this deploy. */
  available: boolean;
  /** Razorpay is set up now: connecting Cashfree replaces it. */
  razorpayConnected: boolean;
  /** `?cashfree=` from the redirect back. */
  outcome: string | null;
  /** Cashfree refused to start a buyer's payment; `at` is display text. */
  issue: { kind: "auth" | "account"; at: string } | null;
  planEligible: boolean;
  encryptionConfigured: boolean;
  isOwner: boolean;
};

const CONNECT_HREF = cashfreeConnectHref();

const primaryBtn =
  "inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground shadow-xs ring-offset-background transition-opacity hover:opacity-90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50";
const secondaryBtn =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-input bg-background px-4 text-sm font-medium ring-offset-background hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50";
const dangerBtn =
  "inline-flex min-h-11 items-center justify-center rounded-md bg-destructive px-4 text-sm font-medium text-destructive-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50";

export function CashfreeConnectClient({
  storeKind,
  connected: initialConnected,
  merchantId,
  mode,
  needsReconnect,
  available,
  razorpayConnected,
  outcome,
  issue,
  planEligible,
  encryptionConfigured,
  isOwner,
}: CashfreeConnectClientProps) {
  const [connected, setConnected] = useState(initialConnected);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [outcomeShown, setOutcomeShown] = useState(outcome);
  const [pending, startTransition] = useTransition();

  const outcomeMsg = outcomeShown ? cashfreeOutcomeMessage(outcomeShown) : null;
  const issueText =
    issue && connected && outcomeShown !== "connected"
      ? issue.kind === "account"
        ? `Cashfree refused a customer's online payment on ${issue.at}. This usually means your Cashfree account isn't activated yet: finish activation in the Cashfree dashboard. Customers are offered UPI meanwhile.`
        : `Cashfree stopped accepting ${BRAND_NAME}'s access to your account on ${issue.at}. Tap Reconnect Cashfree.`
      : null;

  const explainer = (
    <p className="text-sm text-muted-foreground">
      Customers pay by UPI, card or netbanking on your store page and the order is marked paid automatically. The money
      goes straight into <strong className="font-semibold text-foreground">your own Cashfree account</strong>,{" "}
      {BRAND_NAME} never touches it. Cashfree&apos;s own fees apply.
    </p>
  );

  // Nothing to offer on a deploy without the partner app, unless a link is already saved.
  if (!available && !initialConnected) return null;

  if (!planEligible) {
    return (
      <div className="space-y-4">
        {explainer}
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-center gap-2 text-sm font-medium">
            <Lock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            Online payments are on the Starter plan.
          </p>
          <Link href="/settings/billing" className={primaryBtn}>
            Subscribe to Starter
          </Link>
        </div>
      </div>
    );
  }

  const statusLine = connected
    ? `Connected to Cashfree account ${merchantId ?? ""}${mode === "sandbox" ? " (test mode)" : ""}`
    : null;

  if (!isOwner) {
    return (
      <div className="space-y-3">
        {explainer}
        <p className="text-sm font-medium">
          {statusLine ? `${statusLine}.` : "Not connected."} Only the owner can change this.
        </p>
      </div>
    );
  }

  if (!encryptionConfigured) {
    return (
      <div className="space-y-3">
        {explainer}
        <p className="text-sm text-amber-700">Online payments aren&apos;t switched on for {BRAND_NAME} yet.</p>
      </div>
    );
  }

  function remove() {
    if (pending) return;
    startTransition(async () => {
      try {
        const res = await fetch("/api/vendor/payments", { method: "DELETE", credentials: "include" });
        if (!res.ok) {
          const data: unknown = await res.json().catch(() => null);
          toast.error(
            lastPaymentMethodBlockersFrom(res.status, data)
              ? lastPaymentMethodMessage(storeKind)
              : "Couldn't disconnect. Please try again.",
          );
          return;
        }
        setConnected(false);
        setConfirmRemove(false);
        setOutcomeShown(null);
        toast.success("Cashfree disconnected. Customers will pay by UPI QR instead.");
      } catch {
        toast.error("Network error, please try again.");
      }
    });
  }

  // A plain link, not fetch: the browser has to leave for Cashfree and come back.
  const connectLink = (label: string, primary: boolean) => (
    <a href={CONNECT_HREF} className={primary ? primaryBtn : secondaryBtn}>
      {label}
    </a>
  );

  return (
    <div className="space-y-5">
      {explainer}

      {outcomeMsg ? (
        <p
          role={outcomeMsg.ok ? "status" : "alert"}
          className={outcomeMsg.ok ? "text-sm font-medium text-success" : "text-sm font-medium text-destructive"}
        >
          {outcomeMsg.text}
        </p>
      ) : null}

      <div className="space-y-2" aria-live="polite">
        {statusLine ? (
          <p className="flex items-center gap-2 text-sm font-semibold text-success">
            <Check className="h-4 w-4" aria-hidden="true" />
            {statusLine}
          </p>
        ) : (
          <p className="text-sm font-medium">Not connected.</p>
        )}
        {issueText ? (
          <p role="alert" className="text-sm font-medium text-destructive">
            {issueText}
          </p>
        ) : null}
        {connected && needsReconnect ? (
          <p role="alert" className="text-sm font-medium text-destructive">
            Your Cashfree connection has expired, so customers can&apos;t pay online. Tap Reconnect Cashfree.
          </p>
        ) : null}
      </div>

      {connected ? (
        <div className="flex flex-wrap gap-2">
          {available && (needsReconnect || issue?.kind === "auth") ? connectLink("Reconnect Cashfree", true) : null}
          {confirmRemove ? (
            <>
              <button type="button" onClick={remove} disabled={pending} className={dangerBtn}>
                {pending ? "Disconnecting…" : "Yes, disconnect"}
              </button>
              <button type="button" onClick={() => setConfirmRemove(false)} className={secondaryBtn}>
                Keep connected
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setConfirmRemove(true)} className={secondaryBtn}>
              Disconnect
            </button>
          )}
        </div>
      ) : razorpayConnected && !confirmReplace ? (
        <div className="space-y-2">
          <button type="button" onClick={() => setConfirmReplace(true)} className={secondaryBtn}>
            Use Cashfree instead
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {razorpayConnected ? (
            <p role="alert" className="text-sm font-medium">
              A store takes online payments through one account. Connecting Cashfree disconnects Razorpay.
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {connectLink("Connect Cashfree", true)}
            {razorpayConnected ? (
              <button type="button" onClick={() => setConfirmReplace(false)} className={secondaryBtn}>
                Keep Razorpay
              </button>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            You&apos;ll sign in to Cashfree and approve {BRAND_NAME}. Nothing to copy or paste. Cashfree checks your
            KYC before you can take real payments; until then customers pay you by UPI.
          </p>
        </div>
      )}
    </div>
  );
}
