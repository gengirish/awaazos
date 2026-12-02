"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { RadioOption } from "@/components/ui/radio-option";
import {
  AFFILIATE_ERROR_TEXT,
  AFFILIATE_NOTE_MAX,
  PAYOUT_METHOD_LABEL,
  PAYOUT_METHODS,
  affiliatePayoutSchema,
} from "@/lib/affiliate";
import { paiseToRupeesInput } from "@/lib/cash-tender";

/**
 * "Record a payout" on /admin/affiliates: money already sent to the partner by
 * UPI / IMPS / NEFT from our own account (lib/affiliate.ts rule 7). Nothing is
 * transferred from here. `suggestedPaise` pre-fills the amount with what is payable.
 */
export function AffiliatePayoutForm({
  partnerId,
  suggestedPaise,
  todayIst,
}: {
  partnerId: string;
  suggestedPaise: number;
  /** "YYYY-MM-DD", the date input's default and maximum. */
  todayIst: string;
}) {
  const router = useRouter();
  const idp = `payout-${partnerId}`;
  const [grossRupees, setGrossRupees] = useState(suggestedPaise > 0 ? paiseToRupeesInput(suggestedPaise) : "");
  const [tdsRupees, setTdsRupees] = useState("");
  const [method, setMethod] = useState<(typeof PAYOUT_METHODS)[number]>("upi");
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState(todayIst);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const payload = { grossRupees, tdsRupees, method, reference, paidOn, note };
    const parsed = affiliatePayoutSchema.safeParse(payload);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check the fields.");
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/affiliates/${partnerId}/payouts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(AFFILIATE_ERROR_TEXT[body?.error ?? ""] ?? "Could not record the payout. Try again.");
        return;
      }
      setReference("");
      setNote("");
      setTdsRupees("");
      router.refresh();
    } catch {
      setError("Could not record the payout. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${idp}-gross`}>Amount settled (₹)</Label>
          <Input
            id={`${idp}-gross`}
            inputMode="decimal"
            value={grossRupees}
            aria-describedby={`${idp}-gross-hint`}
            onChange={(e) => setGrossRupees(e.target.value)}
            className="mt-1"
            required
          />
          <p id={`${idp}-gross-hint`} className="mt-1 text-xs text-muted-foreground">
            Before TDS: what comes off their balance.
          </p>
        </div>
        <div>
          <Label htmlFor={`${idp}-tds`}>
            TDS withheld (₹) <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Input
            id={`${idp}-tds`}
            inputMode="decimal"
            value={tdsRupees}
            placeholder="0"
            onChange={(e) => setTdsRupees(e.target.value)}
            className="mt-1"
          />
        </div>
      </div>
      <fieldset>
        <legend className="text-sm font-medium">Sent by</legend>
        <div className="mt-1 flex flex-wrap gap-2">
          {PAYOUT_METHODS.map((m) => (
            <RadioOption
              key={m}
              name={`${idp}-method`}
              value={m}
              checked={method === m}
              onChange={() => setMethod(m)}
              size="compact"
              label={PAYOUT_METHOD_LABEL[m]}
            />
          ))}
        </div>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${idp}-reference`}>Transfer reference (UTR)</Label>
          <Input
            id={`${idp}-reference`}
            value={reference}
            maxLength={64}
            autoComplete="off"
            onChange={(e) => setReference(e.target.value)}
            className="mt-1"
            required
          />
        </div>
        <div>
          <Label htmlFor={`${idp}-paid-on`}>Paid on</Label>
          <Input
            id={`${idp}-paid-on`}
            type="date"
            value={paidOn}
            max={todayIst}
            onChange={(e) => setPaidOn(e.target.value)}
            className="mt-1"
            required
          />
        </div>
      </div>
      <div>
        <Label htmlFor={`${idp}-note`}>
          Note <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <Input
          id={`${idp}-note`}
          value={note}
          maxLength={AFFILIATE_NOTE_MAX}
          placeholder="November 2026"
          onChange={(e) => setNote(e.target.value)}
          className="mt-1"
        />
      </div>
      {error ? (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      ) : null}
      <Button type="submit" disabled={saving}>
        {saving ? "Recording…" : "Record payout"}
      </Button>
    </form>
  );
}
