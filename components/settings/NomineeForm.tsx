"use client";

import { useState, useTransition } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import {
  EMPTY_NOMINEE,
  MAX_NOMINEES,
  NOMINEE_EMAIL_MAX,
  NOMINEE_MESSAGES,
  NOMINEE_NAME_MAX,
  isBlankNominee,
  type Nominee,
  type NomineeInput,
} from "@/lib/data-nominee";
import { formatIndianMobile } from "@/lib/phone";

type Field = keyof NomineeInput;
type FieldErrors = Record<number, Partial<Record<Field, string>>>;

const INPUT_CLASS =
  "flex min-h-11 w-full rounded-md border border-input bg-background px-3 text-base ring-offset-background focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 aria-invalid:border-destructive";

function toRows(saved: readonly Nominee[]): NomineeInput[] {
  const rows = saved.map((n) => ({ name: n.name, email: n.email ?? "", phone: formatIndianMobile(n.phone) }));
  return rows.length ? rows : [{ ...EMPTY_NOMINEE }];
}

/** The same checks the server makes, so most mistakes show before a round trip. */
function checkRows(rows: readonly NomineeInput[], ownEmail: string): FieldErrors {
  const errors: FieldErrors = {};
  rows.forEach((n, i) => {
    if (isBlankNominee(n)) return;
    const e: Partial<Record<Field, string>> = {};
    if (!n.name.trim()) e.name = NOMINEE_MESSAGES.nameRequired;
    if (!n.email.trim() && !n.phone.trim()) e.email = NOMINEE_MESSAGES.contactRequired;
    else if (n.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(n.email.trim())) e.email = NOMINEE_MESSAGES.emailInvalid;
    else if (n.email.trim().toLowerCase() === ownEmail.trim().toLowerCase()) e.email = NOMINEE_MESSAGES.notYourself;
    if (n.phone.trim() && n.phone.replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "").length !== 10) {
      e.phone = NOMINEE_MESSAGES.phoneInvalid;
    }
    if (Object.keys(e).length) errors[i] = e;
  });
  return errors;
}

/**
 * Settings → Nominee: up to MAX_NOMINEES people who may use this person's data rights if they die
 * or can't act. Saves the whole list with `PUT /api/me/nominees` (rules in lib/data-nominee.ts).
 */
export function NomineeForm({ initial, ownEmail }: { initial: readonly Nominee[]; ownEmail: string }) {
  const [rows, setRows] = useState<NomineeInput[]>(() => toRows(initial));
  const [savedJson, setSavedJson] = useState(() => JSON.stringify(toRows(initial)));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const dirty = JSON.stringify(rows) !== savedJson;

  function update(i: number, field: Field, value: string) {
    setRows((prev) => prev.map((r, j) => (j === i ? { ...r, [field]: value } : r)));
    setErrors((prev) => {
      if (!prev[i]?.[field]) return prev;
      const next = { ...prev, [i]: { ...prev[i] } };
      delete next[i][field];
      return next;
    });
  }

  function remove(i: number) {
    setRows((prev) => {
      const next = prev.filter((_, j) => j !== i);
      return next.length ? next : [{ ...EMPTY_NOMINEE }];
    });
    setErrors({});
  }

  function save() {
    setFormError(null);
    const local = checkRows(rows, ownEmail);
    if (Object.keys(local).length) {
      setErrors(local);
      return;
    }
    const filled = rows.filter((r) => !isBlankNominee(r));
    startTransition(async () => {
      try {
        const res = await fetch("/api/me/nominees", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ nominees: filled }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          data?: Nominee[];
          issues?: { path: (string | number)[]; message: string }[];
        };
        if (!res.ok) {
          if (res.status === 400 && data.issues?.length) {
            // Server paths index the rows that were sent: map them back to the form's rows.
            const sentIndex = rows.map((r, i) => (isBlankNominee(r) ? -1 : i)).filter((i) => i >= 0);
            const next: FieldErrors = {};
            for (const issue of data.issues) {
              const [, idx, field] = issue.path;
              if (typeof idx === "number" && typeof field === "string" && sentIndex[idx] !== undefined) {
                const row = sentIndex[idx];
                next[row] = { ...next[row], [field as Field]: issue.message };
              } else {
                setFormError(issue.message);
              }
            }
            setErrors(next);
            return;
          }
          setFormError(
            res.status === 429
              ? "You've saved many times this hour. Try again in an hour."
              : "Couldn't save. Check your connection and try again.",
          );
          return;
        }
        const saved = toRows(data.data ?? []);
        setRows(saved);
        setSavedJson(JSON.stringify(saved));
        setErrors({});
        toast.success(filled.length ? "Nominee saved." : "Nominee removed.");
      } catch {
        setFormError("Couldn't save. Check your connection and try again.");
      }
    });
  }

  return (
    <div className="space-y-4">
      {rows.map((row, i) => {
        const e = errors[i] ?? {};
        const id = (f: Field) => `nominee-${i}-${f}`;
        return (
          <fieldset key={i} className="space-y-3 rounded-md border border-border p-3 sm:p-4">
            <legend className="px-1 text-sm font-semibold text-foreground">
              {rows.length > 1 ? `Nominee ${i + 1}` : "Your nominee"}
            </legend>
            <div className="space-y-1">
              <label htmlFor={id("name")} className="text-sm font-medium">
                Full name
              </label>
              <input
                id={id("name")}
                autoComplete="off"
                maxLength={NOMINEE_NAME_MAX}
                value={row.name}
                onChange={(ev) => update(i, "name", ev.target.value)}
                aria-invalid={e.name ? true : undefined}
                aria-describedby={e.name ? `${id("name")}-error` : undefined}
                className={INPUT_CLASS}
              />
              {e.name ? (
                <p id={`${id("name")}-error`} className="text-xs text-destructive">
                  {e.name}
                </p>
              ) : null}
            </div>
            <div className="space-y-1">
              <label htmlFor={id("email")} className="text-sm font-medium">
                Their email
              </label>
              <input
                id={id("email")}
                type="email"
                inputMode="email"
                autoComplete="off"
                maxLength={NOMINEE_EMAIL_MAX}
                value={row.email}
                onChange={(ev) => update(i, "email", ev.target.value)}
                aria-invalid={e.email ? true : undefined}
                aria-describedby={e.email ? `${id("email")}-error` : undefined}
                className={INPUT_CLASS}
              />
              {e.email ? (
                <p id={`${id("email")}-error`} className="text-xs text-destructive">
                  {e.email}
                </p>
              ) : null}
            </div>
            <div className="space-y-1">
              <label htmlFor={id("phone")} className="text-sm font-medium">
                Their mobile number
              </label>
              <input
                id={id("phone")}
                type="tel"
                inputMode="tel"
                autoComplete="off"
                maxLength={16}
                placeholder="98765 43210"
                value={row.phone}
                onChange={(ev) => update(i, "phone", ev.target.value)}
                aria-invalid={e.phone ? true : undefined}
                aria-describedby={`${id("phone")}-hint`}
                className={INPUT_CLASS}
              />
              <p id={`${id("phone")}-hint`} className={`text-xs ${e.phone ? "text-destructive" : "text-muted-foreground"}`}>
                {e.phone ?? "An email, a mobile number, or both."}
              </p>
            </div>
            {rows.length > 1 || !isBlankNominee(row) ? (
              <Button type="button" variant="outline" size="sm" onClick={() => remove(i)} disabled={pending}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                Remove {row.name.trim() || (rows.length > 1 ? `nominee ${i + 1}` : "nominee")}
              </Button>
            ) : null}
          </fieldset>
        );
      })}

      {rows.length < MAX_NOMINEES ? (
        <Button
          type="button"
          variant="outline"
          onClick={() => setRows((prev) => [...prev, { ...EMPTY_NOMINEE }])}
          disabled={pending}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Add another person
        </Button>
      ) : null}

      {formError ? (
        <Notice tone="danger" role="alert">
          {formError}
        </Notice>
      ) : null}

      <div>
        <Button type="button" onClick={save} disabled={!dirty || pending} aria-busy={pending}>
          {pending ? "Saving…" : dirty ? "Save" : "Saved"}
        </Button>
      </div>
    </div>
  );
}
