"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { FieldMessage, INVALID_INPUT, fieldA11y } from "@/components/admin/affiliate-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { RadioOption } from "@/components/ui/radio-option";
import {
  PAYOUT_DETAILS_ERROR_TEXT,
  payToSchema,
  taxSchema,
  type PayToMethod,
} from "@/lib/partner-payout-details";

/** The masked view, as plain props (dates as ISO strings). */
export type PartnerPayoutDetailsProps = {
  payTo:
    | { method: "upi"; masked: string }
    | { method: "bank"; masked: string; holderName: string; ifsc: string }
    | null;
  accountRemoved: boolean;
  tax: { panMasked: string; panName: string; gstin: string | null } | null;
};

type Errors = Record<string, string | undefined>;
type Status = { tone: "success" | "danger"; text: string } | null;

const RETRY = "Couldn't save just now. Try again in a minute, or write to us.";

function issuesToErrors(issues: { path: PropertyKey[]; message: string }[]): Errors {
  const out: Errors = {};
  for (const i of issues) {
    const key = String(i.path[i.path.length - 1] ?? "form");
    out[key] ??= i.message;
  }
  return out;
}

async function save(body: unknown): Promise<{ ok: true; emailed: boolean } | { ok: false; errors?: Errors; text: string }> {
  try {
    const res = await fetch("/api/partner/payout-details", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as
      | { data?: { emailed?: boolean }; error?: string; issues?: { path: PropertyKey[]; message: string }[] }
      | null;
    if (res.ok) return { ok: true, emailed: json?.data?.emailed === true };
    if (res.status === 400 && json?.issues) return { ok: false, errors: issuesToErrors(json.issues), text: "Check the details above." };
    if (res.status === 429) return { ok: false, text: "Too many saves. Try again in an hour." };
    return { ok: false, text: (json?.error && PAYOUT_DETAILS_ERROR_TEXT[json.error]) || RETRY };
  } catch {
    return { ok: false, text: RETRY };
  }
}

function StatusLine({ status }: { status: Status }) {
  if (!status) return null;
  return status.tone === "success" ? (
    <p role="status" className="mt-2 text-sm font-medium text-success">
      {status.text}
    </p>
  ) : (
    <Notice tone="danger" className="mt-2" role="alert">
      {status.text}
    </Notice>
  );
}

const savedText = (emailed: boolean) =>
  emailed ? "Saved. We've emailed you a note of the change." : "Saved.";

/**
 * "Payout details" on /partner (lib/partner-payout-details.ts rule 1): where we pay
 * the partner, and their PAN and GSTIN. Each part saves on its own. Only masks come
 * back from the server; a saved value is never shown again in full, even here.
 */
export function PartnerPayoutDetailsForm({
  initial,
  configured,
}: {
  initial: PartnerPayoutDetailsProps;
  /** False while the server has no encryption key: nothing can be saved. */
  configured: boolean;
}) {
  if (!configured) {
    return (
      <Notice tone="warning" className="mt-3">
        You can&apos;t add payout details here just yet. We&apos;ll let you know when you can.
      </Notice>
    );
  }
  return (
    <div className="mt-3 space-y-6">
      <PayToPart initial={initial.payTo} removed={initial.accountRemoved} />
      <TaxPart initial={initial.tax} />
    </div>
  );
}

function PayToPart({ initial, removed }: { initial: PartnerPayoutDetailsProps["payTo"]; removed: boolean }) {
  const router = useRouter();
  const idp = "payto";
  const [editing, setEditing] = useState(initial === null);
  const [method, setMethod] = useState<PayToMethod>(initial?.method ?? "upi");
  const [v, setV] = useState({ upiId: "", holderName: "", accountNumber: "", accountNumberConfirm: "", ifsc: "" });
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  const set = (k: keyof typeof v, value: string) => {
    setV((x) => ({ ...x, [k]: value }));
    setErrors((e) => (e[k] ? { ...e, [k]: undefined } : e));
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setStatus(null);
    const body =
      method === "upi"
        ? { method, upiId: v.upiId }
        : { method, holderName: v.holderName, accountNumber: v.accountNumber, accountNumberConfirm: v.accountNumberConfirm, ifsc: v.ifsc };
    const parsed = payToSchema.safeParse(body);
    if (!parsed.success) {
      const errs = issuesToErrors(parsed.error.issues);
      setErrors(errs);
      const first = Object.keys(errs)[0];
      if (first) document.getElementById(`${idp}-${first}`)?.focus();
      return;
    }
    setBusy(true);
    const r = await save({ payTo: body });
    setBusy(false);
    if (r.ok) {
      setStatus({ tone: "success", text: savedText(r.emailed) });
      setEditing(false);
      setV({ upiId: "", holderName: "", accountNumber: "", accountNumberConfirm: "", ifsc: "" });
      router.refresh();
    } else {
      if (r.errors) setErrors(r.errors);
      setStatus({ tone: "danger", text: r.text });
    }
  }

  return (
    <div>
      <h3 className="text-sm font-semibold text-foreground">Where we pay you</h3>
      {!editing && initial ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-foreground" data-testid="payto-current">
            {initial.method === "upi" ? (
              <>
                UPI <span className="font-mono">{initial.masked}</span>
              </>
            ) : (
              <>
                Bank account <span className="font-mono">{initial.masked}</span> · {initial.ifsc} · {initial.holderName}
              </>
            )}
          </p>
          <Button type="button" variant="outline" onClick={() => (setEditing(true), setStatus(null))}>
            Change
          </Button>
        </div>
      ) : (
        <form onSubmit={submit} noValidate className="mt-2 space-y-3">
          {removed && !initial ? (
            <p className="text-sm text-muted-foreground">
              We removed your earlier account details when your partner account was archived. Add them again to be paid.
            </p>
          ) : null}
          <fieldset>
            <legend className="sr-only">How should we pay you?</legend>
            <div className="grid grid-cols-2 gap-2">
              <RadioOption name="payto-method" label="UPI" checked={method === "upi"} onChange={() => setMethod("upi")} />
              <RadioOption
                name="payto-method"
                label="Bank account"
                checked={method === "bank"}
                onChange={() => setMethod("bank")}
              />
            </div>
          </fieldset>
          {method === "upi" ? (
            <div>
              <Label htmlFor={`${idp}-upiId`}>UPI ID</Label>
              <Input
                {...fieldA11y(idp, "upiId", errors.upiId)}
                className={INVALID_INPUT}
                value={v.upiId}
                onChange={(e) => set("upiId", e.target.value)}
                placeholder="name@okhdfc"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                inputMode="email"
              />
              <FieldMessage prefix={idp} name="upiId" error={errors.upiId} hint="The UPI ID money should reach." />
            </div>
          ) : (
            <>
              <div>
                <Label htmlFor={`${idp}-holderName`}>Account holder&apos;s name</Label>
                <Input
                  {...fieldA11y(idp, "holderName", errors.holderName)}
                  className={INVALID_INPUT}
                  value={v.holderName}
                  onChange={(e) => set("holderName", e.target.value)}
                  autoComplete="name"
                />
                <FieldMessage prefix={idp} name="holderName" error={errors.holderName} hint="As the bank has it." />
              </div>
              <div>
                <Label htmlFor={`${idp}-accountNumber`}>Account number</Label>
                <Input
                  {...fieldA11y(idp, "accountNumber", errors.accountNumber)}
                  className={INVALID_INPUT}
                  value={v.accountNumber}
                  onChange={(e) => set("accountNumber", e.target.value)}
                  inputMode="numeric"
                  autoComplete="off"
                  spellCheck={false}
                />
                <FieldMessage prefix={idp} name="accountNumber" error={errors.accountNumber} />
              </div>
              <div>
                <Label htmlFor={`${idp}-accountNumberConfirm`}>Account number again</Label>
                <Input
                  {...fieldA11y(idp, "accountNumberConfirm", errors.accountNumberConfirm)}
                  className={INVALID_INPUT}
                  value={v.accountNumberConfirm}
                  onChange={(e) => set("accountNumberConfirm", e.target.value)}
                  onPaste={(e) => e.preventDefault()}
                  inputMode="numeric"
                  autoComplete="off"
                  spellCheck={false}
                />
                <FieldMessage
                  prefix={idp}
                  name="accountNumberConfirm"
                  error={errors.accountNumberConfirm}
                  hint="Type it again, so a slip doesn't send money to someone else."
                />
              </div>
              <div>
                <Label htmlFor={`${idp}-ifsc`}>IFSC</Label>
                <Input
                  {...fieldA11y(idp, "ifsc", errors.ifsc)}
                  className={`${INVALID_INPUT} uppercase`}
                  value={v.ifsc}
                  onChange={(e) => set("ifsc", e.target.value)}
                  placeholder="HDFC0001234"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                />
                <FieldMessage prefix={idp} name="ifsc" error={errors.ifsc} hint="On your cheque book or passbook." />
              </div>
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save where we pay you"}
            </Button>
            {initial ? (
              <Button type="button" variant="ghost" onClick={() => (setEditing(false), setErrors({}))}>
                Cancel
              </Button>
            ) : null}
          </div>
        </form>
      )}
      <StatusLine status={status} />
    </div>
  );
}

function TaxPart({ initial }: { initial: PartnerPayoutDetailsProps["tax"] }) {
  const router = useRouter();
  const idp = "tax";
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState({ pan: "", panName: "", gstin: "" });
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  const set = (k: keyof typeof v, value: string) => {
    setV((x) => ({ ...x, [k]: value }));
    setErrors((e) => (e[k] ? { ...e, [k]: undefined } : e));
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setStatus(null);
    const parsed = taxSchema.safeParse(v);
    if (!parsed.success) {
      const errs = issuesToErrors(parsed.error.issues);
      setErrors(errs);
      const first = Object.keys(errs)[0];
      if (first) document.getElementById(`${idp}-${first}`)?.focus();
      return;
    }
    setBusy(true);
    const r = await save({ tax: v });
    setBusy(false);
    if (r.ok) {
      setStatus({ tone: "success", text: savedText(r.emailed) });
      setEditing(false);
      setV({ pan: "", panName: "", gstin: "" });
      router.refresh();
    } else {
      if (r.errors) setErrors(r.errors);
      setStatus({ tone: "danger", text: r.text });
    }
  }

  return (
    <div>
      <h3 className="text-sm font-semibold text-foreground">PAN and GST</h3>
      {!editing ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          {initial ? (
            <p className="text-sm text-foreground" data-testid="tax-current">
              PAN <span className="font-mono">{initial.panMasked}</span> · {initial.panName}
              {initial.gstin ? (
                <>
                  {" "}
                  · GSTIN <span className="font-mono">{initial.gstin}</span>
                </>
              ) : null}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              We need your PAN only when the law asks us to deduct tax (TDS) from a payout. You can add it now or when we
              ask. If you&apos;re registered for GST, add your GSTIN too.
            </p>
          )}
          <Button type="button" variant="outline" onClick={() => (setEditing(true), setStatus(null))}>
            {initial ? "Change" : "Add PAN"}
          </Button>
        </div>
      ) : (
        <form onSubmit={submit} noValidate className="mt-2 space-y-3">
          <div>
            <Label htmlFor={`${idp}-pan`}>PAN</Label>
            <Input
              {...fieldA11y(idp, "pan", errors.pan)}
              className={`${INVALID_INPUT} uppercase`}
              value={v.pan}
              onChange={(e) => set("pan", e.target.value)}
              placeholder="ABCDE1234F"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={12}
            />
            <FieldMessage prefix={idp} name="pan" error={errors.pan} />
          </div>
          <div>
            <Label htmlFor={`${idp}-panName`}>Name on the PAN card</Label>
            <Input
              {...fieldA11y(idp, "panName", errors.panName)}
              className={INVALID_INPUT}
              value={v.panName}
              onChange={(e) => set("panName", e.target.value)}
              autoComplete="name"
            />
            <FieldMessage prefix={idp} name="panName" error={errors.panName} />
          </div>
          <div>
            <Label htmlFor={`${idp}-gstin`}>GSTIN (only if registered for GST)</Label>
            <Input
              {...fieldA11y(idp, "gstin", errors.gstin)}
              className={`${INVALID_INPUT} uppercase`}
              value={v.gstin}
              onChange={(e) => set("gstin", e.target.value)}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={17}
            />
            <FieldMessage prefix={idp} name="gstin" error={errors.gstin} hint="Leave empty if you aren't." />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save PAN and GST"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => (setEditing(false), setErrors({}))}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      <StatusLine status={status} />
    </div>
  );
}
