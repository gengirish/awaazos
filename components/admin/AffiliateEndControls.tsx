"use client";

import { Mail } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { FieldMessage, INVALID_INPUT, fieldA11y, fieldIds } from "@/components/admin/affiliate-field";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { RadioOption } from "@/components/ui/radio-option";
import { AFFILIATE_ERROR_TEXT, fieldErrorsFromIssues } from "@/lib/affiliate";
import {
  PARTNER_END_ERROR_TEXT,
  PARTNER_END_FIELDS,
  PARTNER_END_REASON_MAX,
  PARTNER_ENDED_BY,
  PARTNER_ENDED_BY_ADMIN_LABEL,
  partnerEndSchema,
  type PartnerEndField,
  type PartnerEndedBy,
} from "@/lib/partner-ending";

const TEXTAREA =
  "flex w-full rounded-md border border-input bg-background px-3 py-2 text-base ring-offset-background focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

const errorText = (code: string | undefined) =>
  PARTNER_END_ERROR_TEXT[code ?? ""] ?? AFFILIATE_ERROR_TEXT[code ?? ""] ?? null;

type Errors = Partial<Record<PartnerEndField, string>>;

/**
 * "End the partnership" on a partner's card (lib/partner-ending.ts): final, so it
 * asks who is ending it, the reason for a conduct ending (it goes in the email),
 * the partner's code typed out, and then a confirm. The server checks everything again.
 */
export function AffiliateEndForm({ partnerId, code, name }: { partnerId: string; code: string; name: string }) {
  const router = useRouter();
  const idp = `end-${partnerId}`;
  const [endedBy, setEndedBy] = useState<PartnerEndedBy | null>(null);
  const [reason, setReason] = useState("");
  const [confirmCode, setConfirmCode] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<Errors>({});
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const values = { endedBy: endedBy ?? undefined, reason, confirmCode };
  const parsed = partnerEndSchema.safeParse(values);
  const live: Errors = parsed.success ? {} : fieldErrorsFromIssues(parsed.error.issues, PARTNER_END_FIELDS);
  if (!live.confirmCode && confirmCode.trim() && confirmCode.trim().toLowerCase() !== code) {
    live.confirmCode = PARTNER_END_ERROR_TEXT.confirm_code_mismatch;
  }
  const errorFor = (f: PartnerEndField) => serverErrors[f] ?? (submitted ? live[f] : undefined);

  function check(e: React.FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    setError(null);
    const firstBad = PARTNER_END_FIELDS.find((f) => live[f]);
    if (firstBad) {
      const target = firstBad === "endedBy" ? `${idp}-by-${PARTNER_ENDED_BY[0]}` : fieldIds(idp, firstBad).input;
      document.getElementById(target)?.focus();
      return;
    }
    setConfirmOpen(true);
  }

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/affiliates/${partnerId}/end`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string; issues?: unknown } | null;
        if (body?.error === "confirm_code_mismatch") {
          setServerErrors({ confirmCode: PARTNER_END_ERROR_TEXT.confirm_code_mismatch });
          return;
        }
        const fromIssues = fieldErrorsFromIssues(body?.issues, PARTNER_END_FIELDS);
        if (PARTNER_END_FIELDS.some((f) => fromIssues[f])) {
          setServerErrors(fromIssues);
          return;
        }
        setError(errorText(body?.error) ?? "Could not end the partnership. Try again.");
        return;
      }
      router.refresh();
    } catch {
      setError("Could not end the partnership. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={check} className="space-y-3" noValidate>
      <p className="text-sm text-muted-foreground">
        This can&apos;t be undone. Their link stops counting new sign-ups for good; stores they already brought keep
        earning and money due is still paid. We email them a final statement with the figures as they stand now.
      </p>
      <fieldset aria-describedby={fieldIds(idp, "endedBy").message}>
        <legend className="text-sm font-medium">Who is ending it?</legend>
        <div className="mt-1 grid gap-2">
          {PARTNER_ENDED_BY.map((v) => (
            <RadioOption
              key={v}
              id={`${idp}-by-${v}`}
              name={`${idp}-by`}
              value={v}
              checked={endedBy === v}
              onChange={() => {
                setEndedBy(v);
                setServerErrors({});
              }}
              invalid={Boolean(errorFor("endedBy"))}
              label={PARTNER_ENDED_BY_ADMIN_LABEL[v]}
            />
          ))}
        </div>
        <FieldMessage prefix={idp} name="endedBy" error={errorFor("endedBy")} />
      </fieldset>
      {endedBy === "conduct" ? (
        <div>
          <Label htmlFor={fieldIds(idp, "reason").input}>Why (the partner reads this)</Label>
          <textarea
            {...fieldA11y(idp, "reason", errorFor("reason"))}
            value={reason}
            maxLength={PARTNER_END_REASON_MAX}
            onChange={(e) => {
              setReason(e.target.value);
              setServerErrors((s) => ({ ...s, reason: undefined }));
            }}
            className={`${TEXTAREA} ${INVALID_INPUT} mt-1 min-h-24 text-sm`}
            required
          />
          <FieldMessage
            prefix={idp}
            name="reason"
            error={errorFor("reason")}
            hint="Which rule, and what happened. No buyer's details."
          />
        </div>
      ) : null}
      <div>
        <Label htmlFor={fieldIds(idp, "confirmCode").input}>
          Type <span className="font-mono">{code}</span> to confirm
        </Label>
        <Input
          {...fieldA11y(idp, "confirmCode", errorFor("confirmCode"))}
          value={confirmCode}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          onChange={(e) => {
            setConfirmCode(e.target.value);
            setServerErrors((s) => ({ ...s, confirmCode: undefined }));
          }}
          className={`mt-1 ${INVALID_INPUT}`}
          required
        />
        <FieldMessage prefix={idp} name="confirmCode" error={errorFor("confirmCode")} />
      </div>
      <Button type="submit" variant="destructive" size="sm" disabled={busy}>
        End the partnership
      </Button>
      {error ? (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      ) : null}
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`End the partnership with ${name}?`}
        description="This is final. We record it, stop their link and email them their final statement."
        confirmLabel="End the partnership"
        destructive
        onConfirm={() => {
          setConfirmOpen(false);
          void send();
        }}
      />
    </form>
  );
}

/** "Send the final statement again" on an ended partner's card. */
export function AffiliateFinalStatementResend({ partnerId }: { partnerId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch(`/api/admin/affiliates/${partnerId}/end/email`, { method: "POST" });
      const body = (await res.json().catch(() => null)) as
        | { data?: { emailed: boolean; noAddress: boolean }; error?: string }
        | null;
      if (!res.ok || !body?.data) {
        setStatus(errorText(body?.error) ?? "Could not send it. Try again.");
        return;
      }
      setStatus(
        body.data.emailed
          ? "Sent."
          : body.data.noAddress
            ? "No email address on file. Add one under Edit details, or send the statement yourself."
            : "The email didn't go. Try again later.",
      );
      router.refresh();
    } catch {
      setStatus("Could not send it. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={send}>
        <Mail className="h-4 w-4" aria-hidden="true" />
        Send the final statement again
      </Button>
      <p aria-live="polite" className="mt-1 min-h-4 text-xs text-muted-foreground">
        {status ?? ""}
      </p>
    </div>
  );
}
