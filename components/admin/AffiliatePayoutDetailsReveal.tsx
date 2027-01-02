"use client";

import { Eye, EyeOff } from "lucide-react";
import { useState } from "react";

import { PartnerCopyButton } from "@/components/partner/PartnerCopyButton";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";

type Revealed = {
  payTo:
    | { method: "upi"; upiId: string }
    | { method: "bank"; accountNumber: string; holderName: string; ifsc: string }
    | null;
  tax: { pan: string; panName: string; gstin: string | null } | null;
};

const ERROR_TEXT: Record<string, string> = {
  no_payout_details: "This partner hasn't entered any payout details.",
  payout_details_unavailable: "PARTNER_DETAILS_ENCRYPTION_KEY isn't set on the server, so the details can't be read.",
};

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="min-w-0 text-sm">
        <span className="text-muted-foreground">{label}: </span>
        <span className="break-all font-mono text-foreground">{value}</span>
      </p>
      <PartnerCopyButton text={value} label={label} />
    </div>
  );
}

/**
 * "Show payout details" on a partner card (lib/partner-payout-details.ts rule 3):
 * asks the server, which records the reveal first, then shows the full values to
 * copy into the bank app. Kept only in this component's memory; "Hide" forgets them.
 */
export function AffiliatePayoutDetailsReveal({ partnerId, name }: { partnerId: string; name: string }) {
  const [shown, setShown] = useState<Revealed | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function reveal() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/affiliates/${partnerId}/payout-details/reveal`, { method: "POST" });
      const json = (await res.json().catch(() => null)) as { data?: Revealed; error?: string } | null;
      if (res.ok && json?.data) setShown(json.data);
      else if (res.status === 429) setError("Too many reveals this hour. Try again later.");
      else setError((json?.error && ERROR_TEXT[json.error]) || "Couldn't load the details. Try again.");
    } catch {
      setError("Couldn't load the details. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!shown) {
    return (
      <div className="mt-2">
        <Button type="button" variant="outline" onClick={reveal} disabled={busy} aria-label={`Show ${name}'s payout details`}>
          <Eye className="h-4 w-4" aria-hidden="true" />
          {busy ? "Loading…" : "Show payout details"}
        </Button>
        <p className="mt-1 text-xs text-muted-foreground">Each time you show them, we record who and when.</p>
        {error ? (
          <Notice tone="danger" role="alert" className="mt-2">
            {error}
          </Notice>
        ) : null}
      </div>
    );
  }

  return (
    <div className="mt-2 space-y-2 rounded-md border bg-muted/40 p-3" data-testid="payout-details-revealed">
      {shown.payTo?.method === "upi" ? <Row label="UPI ID" value={shown.payTo.upiId} /> : null}
      {shown.payTo?.method === "bank" ? (
        <>
          <Row label="Account holder" value={shown.payTo.holderName} />
          <Row label="Account number" value={shown.payTo.accountNumber} />
          <Row label="IFSC" value={shown.payTo.ifsc} />
        </>
      ) : null}
      {!shown.payTo ? <p className="text-sm text-muted-foreground">No account to pay to.</p> : null}
      {shown.tax ? (
        <>
          <Row label="PAN" value={shown.tax.pan} />
          <Row label="Name on PAN" value={shown.tax.panName} />
          {shown.tax.gstin ? <Row label="GSTIN" value={shown.tax.gstin} /> : null}
        </>
      ) : null}
      <Button type="button" variant="ghost" onClick={() => setShown(null)}>
        <EyeOff className="h-4 w-4" aria-hidden="true" />
        Hide
      </Button>
    </div>
  );
}
