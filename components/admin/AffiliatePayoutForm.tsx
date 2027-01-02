"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { FieldMessage, INVALID_INPUT, fieldA11y, fieldIds } from "@/components/admin/affiliate-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatINR } from "@/lib/currency";
import { Notice } from "@/components/ui/notice";
import { RadioOption } from "@/components/ui/radio-option";
import {
  AFFILIATE_ERROR_TEXT,
  AFFILIATE_NOTE_MAX,
  PAYOUT_ERROR_FIELD,
  PAYOUT_FIELDS,
  PAYOUT_METHOD_LABEL,
  PAYOUT_METHODS,
  PAYOUT_REFERENCE_MAX,
  affiliatePayoutSchema,
  fieldErrorsFromIssues,
  payoutBelowMinimumText,
  payoutBlock,
  payoutOverPayableText,
  type PayoutField,
} from "@/lib/affiliate";
import { paiseToRupeesInput, parseRupeesInput } from "@/lib/cash-tender";

type PayoutErrors = Partial<Record<PayoutField, string>>;
type Values = {
  grossRupees: string;
  tdsRupees: string;
  method: (typeof PAYOUT_METHODS)[number];
  reference: string;
  paidOn: string;
  note: string;
};

/** Each field's input id suffix. */
const INPUT_NAME: Record<PayoutField, string> = {
  grossRupees: "gross",
  tdsRupees: "tds",
  method: "method",
  reference: "reference",
  paidOn: "paid-on",
  note: "note",
};

/** The schema's messages, plus "more than payable" on the amount (the server's own rule, on the page's balance). */
function validate(v: Values, payablePaise: number): PayoutErrors {
  const parsed = affiliatePayoutSchema.safeParse(v);
  const errors: PayoutErrors = parsed.success ? {} : fieldErrorsFromIssues(parsed.error.issues, PAYOUT_FIELDS);
  // The amount is judged on its own, so "over payable" shows while other fields are still empty.
  const grossPaise = parseRupeesInput(v.grossRupees.trim());
  if (!errors.grossRupees && grossPaise !== null && payoutBlock(grossPaise, payablePaise) === "payout_over_payable") {
    errors.grossRupees = payoutOverPayableText(payablePaise);
  }
  return errors;
}

/**
 * "Record a payout" on /admin/affiliates: money already sent to the partner by
 * UPI / IMPS / NEFT from our own account (lib/affiliate.ts rule 7). Nothing is
 * transferred from here. Below the payout minimum the form is shown disabled
 * with the reason (rule 8); the server checks again on a balance it recomputes,
 * and its answer is the one that counts.
 */
export function AffiliatePayoutForm({
  partnerId,
  payablePaise,
  todayIst,
  onFile,
}: {
  partnerId: string;
  /** Payable now, as the page computed it. Pre-fills the amount. */
  payablePaise: number;
  /** "YYYY-MM-DD", the date input's default and maximum. */
  todayIst: string;
  /** What the partner has on file (lib/partner-payout-details.ts rule 5). Shown, never a block. */
  onFile?: PayoutOnFile;
}) {
  const router = useRouter();
  const idp = `payout-${partnerId}`;
  const blocked = payoutBlock(0, payablePaise) === "payout_below_minimum";
  const [values, setValues] = useState<Values>({
    grossRupees: payablePaise > 0 ? paiseToRupeesInput(payablePaise) : "",
    tdsRupees: "",
    method: onFile?.method ?? "upi",
    reference: "",
    paidOn: todayIst,
    note: "",
  });
  const [touched, setTouched] = useState<Partial<Record<PayoutField, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<PayoutErrors>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const live = validate(values, payablePaise);
  const errorFor = (f: PayoutField): string | undefined =>
    serverErrors[f] ?? (touched[f] || submitted ? live[f] : undefined);

  function set<K extends keyof Values>(key: K, value: Values[K]) {
    setValues((v) => ({ ...v, [key]: value }));
    setServerErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));
  }
  const leave = (f: PayoutField) => setTouched((t) => (t[f] ? t : { ...t, [f]: true }));
  const focusField = (f: PayoutField) => document.getElementById(fieldIds(idp, INPUT_NAME[f]).input)?.focus();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (blocked) return;
    setSubmitted(true);
    setError(null);
    const firstBad = PAYOUT_FIELDS.find((f) => live[f]);
    if (firstBad) {
      focusField(firstBad);
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/affiliates/${partnerId}/payouts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as
          | { error?: string; issues?: unknown; payablePaise?: number }
          | null;
        const code = body?.error ?? "";
        const field = PAYOUT_ERROR_FIELD[code];
        const fromIssues = fieldErrorsFromIssues(body?.issues, PAYOUT_FIELDS);
        if (code === "payout_below_minimum" && typeof body?.payablePaise === "number") {
          // The balance changed since the page loaded (another payout, a refund).
          setError(`${payoutBelowMinimumText(body.payablePaise)} Reload the page.`);
          router.refresh();
        } else if (field) {
          const text =
            code === "payout_over_payable" && typeof body?.payablePaise === "number"
              ? payoutOverPayableText(body.payablePaise)
              : AFFILIATE_ERROR_TEXT[code];
          setServerErrors({ [field]: text });
          focusField(field);
        } else if (PAYOUT_FIELDS.some((f) => fromIssues[f])) {
          setServerErrors(fromIssues);
          focusField(PAYOUT_FIELDS.find((f) => fromIssues[f])!);
        } else {
          setError(AFFILIATE_ERROR_TEXT[code] ?? "Could not record the payout. Try again.");
        }
        return;
      }
      setValues((v) => ({ ...v, reference: "", note: "", tdsRupees: "" }));
      setTouched({});
      setSubmitted(false);
      router.refresh();
    } catch {
      setError("Could not record the payout. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  const reasonId = `${idp}-blocked`;
  return (
    <form onSubmit={submit} className="space-y-3" noValidate aria-describedby={blocked ? reasonId : undefined}>
      {blocked ? (
        <Notice id={reasonId} tone="warning">
          {payoutBelowMinimumText(payablePaise)} Smaller balances carry over to the next payout.
        </Notice>
      ) : null}
      {onFile ? <OnFileLines onFile={onFile} /> : null}
      <fieldset disabled={blocked} className="min-w-0 space-y-3 disabled:opacity-70">
        <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
          <div>
            <Label htmlFor={fieldIds(idp, "gross").input}>Amount settled (₹)</Label>
            <Input
              {...fieldA11y(idp, "gross", errorFor("grossRupees"))}
              inputMode="decimal"
              value={values.grossRupees}
              onChange={(e) => set("grossRupees", e.target.value)}
              onBlur={() => leave("grossRupees")}
              className={`mt-1 ${INVALID_INPUT}`}
              required
            />
            <FieldMessage
              prefix={idp}
              name="gross"
              error={errorFor("grossRupees")}
              hint="Before TDS: what comes off their balance."
            />
          </div>
          <div>
            <Label htmlFor={fieldIds(idp, "tds").input}>
              TDS withheld (₹) <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input
              {...fieldA11y(idp, "tds", errorFor("tdsRupees"))}
              inputMode="decimal"
              value={values.tdsRupees}
              placeholder="0"
              onChange={(e) => set("tdsRupees", e.target.value)}
              onBlur={() => leave("tdsRupees")}
              className={`mt-1 ${INVALID_INPUT}`}
            />
            <FieldMessage prefix={idp} name="tds" error={errorFor("tdsRupees")} hint="Less than the amount." />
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
                checked={values.method === m}
                onChange={() => set("method", m)}
                size="compact"
                label={PAYOUT_METHOD_LABEL[m]}
              />
            ))}
          </div>
        </fieldset>
        <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
          <div>
            <Label htmlFor={fieldIds(idp, "reference").input}>Transfer reference (UTR)</Label>
            <Input
              {...fieldA11y(idp, "reference", errorFor("reference"))}
              value={values.reference}
              maxLength={PAYOUT_REFERENCE_MAX}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              onChange={(e) => set("reference", e.target.value)}
              onBlur={() => leave("reference")}
              className={`mt-1 ${INVALID_INPUT}`}
              required
            />
            <FieldMessage prefix={idp} name="reference" error={errorFor("reference")} />
          </div>
          <div>
            <Label htmlFor={fieldIds(idp, "paid-on").input}>Paid on</Label>
            <Input
              {...fieldA11y(idp, "paid-on", errorFor("paidOn"))}
              type="date"
              value={values.paidOn}
              max={todayIst}
              onChange={(e) => set("paidOn", e.target.value)}
              onBlur={() => leave("paidOn")}
              className={`mt-1 ${INVALID_INPUT}`}
              required
            />
            <FieldMessage prefix={idp} name="paid-on" error={errorFor("paidOn")} />
          </div>
        </div>
        <div>
          <Label htmlFor={fieldIds(idp, "note").input}>
            Note <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Input
            {...fieldA11y(idp, "note", errorFor("note"))}
            value={values.note}
            maxLength={AFFILIATE_NOTE_MAX}
            placeholder="November 2026"
            onChange={(e) => set("note", e.target.value)}
            onBlur={() => leave("note")}
            className={`mt-1 ${INVALID_INPUT}`}
          />
          <FieldMessage prefix={idp} name="note" error={errorFor("note")} />
        </div>
      </fieldset>
      {error ? (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      ) : null}
      <Button type="submit" disabled={saving || blocked} aria-describedby={blocked ? reasonId : undefined}>
        {saving ? "Recording…" : "Record payout"}
      </Button>
    </form>
  );
}

export type PayoutOnFile = {
  /** "UPI a•••@okhdfc" / "Bank account ••••1234 (HDFC0001234)", or null when none is on file. */
  payTo: string | null;
  /** The method to pre-fill: a bank account pre-fills IMPS. */
  method: "upi" | "imps";
  panOnFile: boolean;
  /** DD/MM/YYYY when the pay-to account was replaced within the warning window, else null. */
  changedOn: string | null;
  /** Gross recorded in this financial year, and its label ("2026–27"). */
  paidThisFyPaise: number;
  fyLabel: string;
};

/** Above the fields: where to send it, the warnings, and the year's total for TDS. */
function OnFileLines({ onFile }: { onFile: PayoutOnFile }) {
  return (
    <div className="space-y-2 text-sm" data-testid="payout-on-file">
      {onFile.payTo ? (
        <p className="text-foreground">
          Pay to: <span className="font-mono">{onFile.payTo}</span>
        </p>
      ) : (
        <Notice tone="warning">
          No payout details on file. Ask the partner to add them on their partner page before you send money.
        </Notice>
      )}
      {onFile.changedOn ? (
        <Notice tone="warning">
          The account to pay was changed on {onFile.changedOn}. Confirm it with the partner, by phone or a message you
          started, before you pay.
        </Notice>
      ) : null}
      <p className="text-muted-foreground">
        PAN {onFile.panOnFile ? "on file" : "not on file"} · Paid in {onFile.fyLabel}:{" "}
        <span className="font-mono">{formatINR(onFile.paidThisFyPaise)}</span>
      </p>
    </div>
  );
}
