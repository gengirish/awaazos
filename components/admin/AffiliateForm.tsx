"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { FieldMessage, INVALID_INPUT, fieldA11y, fieldIds } from "@/components/admin/affiliate-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import {
  AFFILIATE_CODE_MAX,
  AFFILIATE_DEFAULT_MONTHS,
  AFFILIATE_DEFAULT_NO_END,
  AFFILIATE_DEFAULT_SHARE_BPS,
  AFFILIATE_ERROR_FIELD,
  AFFILIATE_ERROR_TEXT,
  AFFILIATE_FIELDS,
  AFFILIATE_MAX_MONTHS,
  AFFILIATE_MAX_SHARE_BPS,
  AFFILIATE_NAME_MAX,
  AFFILIATE_NOTE_MAX,
  affiliateCreateSchema,
  affiliateFieldErrors,
  affiliateTermsText,
  affiliateUpdateSchema,
  bpsToPercentText,
  normalisePartnerPhone,
  parseShareMonths,
  parseSharePercent,
  suggestAffiliateCode,
  type AffiliateField,
  type AffiliateFieldErrors,
} from "@/lib/affiliate";

export type AffiliateFormValues = {
  name: string;
  email: string | null;
  phone: string | null;
  note: string | null;
  shareBps: number;
  shareMonths: number | null;
};

type Values = {
  name: string;
  code: string;
  email: string;
  phone: string;
  note: string;
  sharePercent: string;
  months: string;
  noEnd: boolean;
};

/** Each schema field's input, by the suffix of its id. */
const INPUT_NAME: Record<AffiliateField, string> = {
  name: "name",
  code: "code",
  email: "email",
  phone: "phone",
  sharePercent: "share",
  shareMonths: "months",
  note: "note",
};

function initialValues(initial?: AffiliateFormValues): Values {
  return {
    name: initial?.name ?? "",
    code: "",
    email: initial?.email ?? "",
    phone: initial?.phone ?? "",
    note: initial?.note ?? "",
    sharePercent: bpsToPercentText(initial?.shareBps ?? AFFILIATE_DEFAULT_SHARE_BPS),
    months: String(initial?.shareMonths ?? AFFILIATE_DEFAULT_MONTHS),
    noEnd: initial ? initial.shareMonths === null : AFFILIATE_DEFAULT_NO_END,
  };
}

/** What the form sends: the text as typed. The route parses it with the same schema. */
function payloadOf(v: Values, editing: boolean) {
  const base = {
    name: v.name,
    email: v.email,
    phone: v.phone,
    note: v.note,
    sharePercent: v.sharePercent,
    shareMonths: v.noEnd ? null : v.months,
  };
  return editing ? base : { ...base, code: v.code };
}

/** The shared schema's message for every bad field (lib/affiliate.ts). */
function validate(v: Values, editing: boolean): AffiliateFieldErrors {
  const schema = editing ? affiliateUpdateSchema : affiliateCreateSchema;
  const parsed = schema.safeParse(payloadOf(v, editing));
  return parsed.success ? {} : affiliateFieldErrors(parsed.error.issues);
}

/**
 * New partner, or edit one, on /admin/affiliates. The share and months are the
 * partner's terms for stores that sign up from now on (lib/affiliate.ts rule 4).
 * The code is set once, at creation.
 *
 * Fields are checked with the routes' own schema: on leaving a field, then as
 * it changes, and all at once on submit (focus moves to the first bad one). An
 * error the route sends back (a taken code, a 400's issues) lands on its field.
 */
export function AffiliateForm({ partnerId, initial }: { partnerId?: string; initial?: AffiliateFormValues }) {
  const router = useRouter();
  const editing = partnerId !== undefined;
  const idp = editing ? `partner-${partnerId}` : "partner-new";

  const [values, setValues] = useState<Values>(() => initialValues(initial));
  const [codeEdited, setCodeEdited] = useState(false);
  const [touched, setTouched] = useState<Partial<Record<AffiliateField, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<AffiliateFieldErrors>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const live = validate(values, editing);
  const errorFor = (f: AffiliateField): string | undefined =>
    serverErrors[f] ?? (touched[f] || submitted ? live[f] : undefined);

  function set<K extends keyof Values>(key: K, value: Values[K], field?: AffiliateField) {
    setValues((v) => ({ ...v, [key]: value }));
    setSaved(false);
    if (field) setServerErrors((e) => (e[field] ? { ...e, [field]: undefined } : e));
  }
  const leave = (f: AffiliateField) => setTouched((t) => (t[f] ? t : { ...t, [f]: true }));

  // The preview: the terms once both are valid; the hint only while one is empty.
  // An invalid value says why under its own field instead.
  const share = parseSharePercent(values.sharePercent);
  const months = values.noEnd ? null : parseShareMonths(values.months);
  const missing = (!share.ok && share.reason === "empty") || (months !== null && !months.ok && months.reason === "empty");
  const preview =
    share.ok && (months === null || months.ok)
      ? `Pays ${affiliateTermsText({ shareBps: share.bps, shareMonths: months === null ? null : months.months })}.`
      : missing
        ? "Enter a share and a number of months."
        : "";

  function focusField(f: AffiliateField) {
    document.getElementById(fieldIds(idp, INPUT_NAME[f]).input)?.focus();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaved(false);
    setSubmitted(true);
    const firstBad = AFFILIATE_FIELDS.find((f) => live[f]);
    if (firstBad) {
      setError(null);
      focusField(firstBad);
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const res = await fetch(editing ? `/api/admin/affiliates/${partnerId}` : "/api/admin/affiliates", {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payloadOf(values, editing)),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string; issues?: unknown } | null;
        const fromIssues = affiliateFieldErrors(body?.issues);
        const codeField = AFFILIATE_ERROR_FIELD[body?.error ?? ""];
        const onFields: AffiliateFieldErrors = codeField
          ? { ...fromIssues, [codeField]: AFFILIATE_ERROR_TEXT[body?.error ?? ""] }
          : fromIssues;
        const first = AFFILIATE_FIELDS.find((f) => onFields[f]);
        if (first) {
          setServerErrors(onFields);
          focusField(first);
        } else {
          setError(AFFILIATE_ERROR_TEXT[body?.error ?? ""] ?? "Could not save. Try again.");
        }
        return;
      }
      if (editing) {
        setSaved(true);
      } else {
        setValues(initialValues());
        setCodeEdited(false);
      }
      setTouched({});
      setSubmitted(false);
      setServerErrors({});
      router.refresh();
    } catch {
      setError("Could not save. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
        <div>
          <Label htmlFor={fieldIds(idp, "name").input}>Name</Label>
          <Input
            {...fieldA11y(idp, "name", errorFor("name"))}
            value={values.name}
            maxLength={AFFILIATE_NAME_MAX}
            placeholder="Priya (SDG Residency group)"
            onChange={(e) => {
              set("name", e.target.value, "name");
              if (!editing && !codeEdited) set("code", suggestAffiliateCode(e.target.value), "code");
            }}
            onBlur={() => leave("name")}
            className={`mt-1 ${INVALID_INPUT}`}
            required
          />
          <FieldMessage prefix={idp} name="name" error={errorFor("name")} />
        </div>
        {editing ? null : (
          <div>
            <Label htmlFor={fieldIds(idp, "code").input}>Link code</Label>
            <div className="mt-1 flex items-center gap-1">
              <span aria-hidden="true" className="font-mono text-sm text-muted-foreground">
                /go/
              </span>
              <Input
                {...fieldA11y(idp, "code", errorFor("code"))}
                value={values.code}
                maxLength={AFFILIATE_CODE_MAX}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                onChange={(e) => {
                  set("code", e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""), "code");
                  setCodeEdited(true);
                }}
                onBlur={() => leave("code")}
                className={INVALID_INPUT}
                required
              />
            </div>
            <FieldMessage
              prefix={idp}
              name="code"
              error={errorFor("code")}
              hint="Can't be changed later: it is in every link the partner shares."
            />
          </div>
        )}
        <div>
          <Label htmlFor={fieldIds(idp, "email").input}>
            Email <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Input
            {...fieldA11y(idp, "email", errorFor("email"))}
            type="email"
            inputMode="email"
            autoComplete="off"
            value={values.email}
            onChange={(e) => set("email", e.target.value, "email")}
            onBlur={() => leave("email")}
            className={`mt-1 ${INVALID_INPUT}`}
          />
          <FieldMessage prefix={idp} name="email" error={errorFor("email")} />
        </div>
        <div>
          <Label htmlFor={fieldIds(idp, "phone").input}>
            Phone <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Input
            {...fieldA11y(idp, "phone", errorFor("phone"))}
            type="tel"
            inputMode="tel"
            autoComplete="off"
            placeholder="98765 43210"
            value={values.phone}
            onChange={(e) => set("phone", e.target.value, "phone")}
            onBlur={() => {
              leave("phone");
              // Show what will be saved: "098765 43210" → "+919876543210".
              const tidy = values.phone.trim() ? normalisePartnerPhone(values.phone.trim()) : "";
              if (tidy !== values.phone && /^\+91[6-9]\d{9}$/.test(tidy)) set("phone", tidy);
            }}
            className={`mt-1 ${INVALID_INPUT}`}
          />
          <FieldMessage prefix={idp} name="phone" error={errorFor("phone")} />
        </div>
      </div>

      <fieldset className="space-y-2 rounded-md border p-3">
        <legend className="px-1 text-sm font-medium">Terms for stores that sign up from now on</legend>
        <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
          <div>
            <Label htmlFor={fieldIds(idp, "share").input}>Share of each payment, excl. GST (%)</Label>
            <Input
              {...fieldA11y(idp, "share", errorFor("sharePercent"))}
              inputMode="decimal"
              value={values.sharePercent}
              onChange={(e) => set("sharePercent", e.target.value, "sharePercent")}
              onBlur={() => leave("sharePercent")}
              className={`mt-1 ${INVALID_INPUT}`}
              required
            />
            <FieldMessage
              prefix={idp}
              name="share"
              error={errorFor("sharePercent")}
              hint={`0.01 to ${AFFILIATE_MAX_SHARE_BPS / 100}, up to two decimals.`}
            />
          </div>
          <div>
            <Label htmlFor={fieldIds(idp, "months").input}>Months from the store&apos;s first payment</Label>
            <Input
              {...fieldA11y(idp, "months", values.noEnd ? undefined : errorFor("shareMonths"))}
              inputMode="numeric"
              value={values.noEnd ? "" : values.months}
              disabled={values.noEnd}
              onChange={(e) => set("months", e.target.value.replace(/\D/g, ""), "shareMonths")}
              onBlur={() => leave("shareMonths")}
              className={`mt-1 ${INVALID_INPUT}`}
            />
            <FieldMessage
              prefix={idp}
              name="months"
              error={values.noEnd ? undefined : errorFor("shareMonths")}
              hint={`1 to ${AFFILIATE_MAX_MONTHS}.`}
            />
            <label className="mt-1 flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={values.noEnd}
                onChange={(e) => set("noEnd", e.target.checked, "shareMonths")}
              />
              For as long as the store pays
            </label>
          </div>
        </div>
        <p className="min-h-5 text-sm text-muted-foreground" aria-live="polite">
          {preview}
          {editing ? `${preview ? " " : ""}Stores this partner already brought keep the terms they signed up under.` : null}
        </p>
      </fieldset>

      <div>
        <Label htmlFor={fieldIds(idp, "note").input}>
          Note <span className="font-normal text-muted-foreground">(optional, only admins see it)</span>
        </Label>
        <Input
          {...fieldA11y(idp, "note", errorFor("note"))}
          value={values.note}
          maxLength={AFFILIATE_NOTE_MAX}
          placeholder="Runs the Yelahanka home bakers group"
          onChange={(e) => set("note", e.target.value, "note")}
          onBlur={() => leave("note")}
          className={`mt-1 ${INVALID_INPUT}`}
        />
        <FieldMessage prefix={idp} name="note" error={errorFor("note")} />
      </div>

      {error ? (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      ) : null}
      {saved ? (
        <p role="status" className="text-sm text-muted-foreground">
          Saved.
        </p>
      ) : null}
      <Button type="submit" disabled={saving}>
        {saving ? "Saving…" : editing ? "Save changes" : "Add partner"}
      </Button>
    </form>
  );
}
