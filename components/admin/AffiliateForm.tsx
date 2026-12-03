"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import {
  AFFILIATE_CODE_MAX,
  AFFILIATE_DEFAULT_MONTHS,
  AFFILIATE_DEFAULT_SHARE_BPS,
  AFFILIATE_ERROR_TEXT,
  AFFILIATE_MAX_MONTHS,
  AFFILIATE_MAX_SHARE_BPS,
  AFFILIATE_NAME_MAX,
  AFFILIATE_NOTE_MAX,
  affiliateCreateSchema,
  affiliateTermsText,
  affiliateUpdateSchema,
  bpsToPercentText,
  parsePercentToBps,
  suggestAffiliateCode,
} from "@/lib/affiliate";

export type AffiliateFormValues = {
  name: string;
  email: string | null;
  phone: string | null;
  note: string | null;
  shareBps: number;
  shareMonths: number | null;
};

/**
 * New partner, or edit one, on /admin/affiliates. The share and months are the
 * partner's terms for stores that sign up from now on (lib/affiliate.ts rule 4).
 * The code is set once, at creation. The routes validate again.
 */
export function AffiliateForm({ partnerId, initial }: { partnerId?: string; initial?: AffiliateFormValues }) {
  const router = useRouter();
  const editing = partnerId !== undefined;
  const idp = editing ? `partner-${partnerId}` : "partner-new";

  const [name, setName] = useState(initial?.name ?? "");
  const [code, setCode] = useState("");
  const [codeEdited, setCodeEdited] = useState(false);
  const [email, setEmail] = useState(initial?.email ?? "");
  const [phone, setPhone] = useState(initial?.phone ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [sharePercent, setSharePercent] = useState(bpsToPercentText(initial?.shareBps ?? AFFILIATE_DEFAULT_SHARE_BPS));
  const [noEnd, setNoEnd] = useState(initial ? initial.shareMonths === null : false);
  const [months, setMonths] = useState(String(initial?.shareMonths ?? AFFILIATE_DEFAULT_MONTHS));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const previewBps = parsePercentToBps(sharePercent);
  const previewMonths = noEnd ? null : /^\d{1,2}$/.test(months.trim()) ? Number(months.trim()) : NaN;
  const preview =
    previewBps !== null && (previewMonths === null || (previewMonths >= 1 && previewMonths <= AFFILIATE_MAX_MONTHS))
      ? affiliateTermsText({ shareBps: previewBps, shareMonths: previewMonths })
      : null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaved(false);
    const monthsValue = noEnd ? null : /^\d+$/.test(months.trim()) ? Number(months.trim()) : -1;
    const payload = { name, email, phone, note, sharePercent, shareMonths: monthsValue };
    const parsed = editing
      ? affiliateUpdateSchema.safeParse(payload)
      : affiliateCreateSchema.safeParse({ ...payload, code });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check the fields.");
      return;
    }
    setError(null);
    setSaving(true);
    try {
      // Send what was typed; the route parses it the same way.
      const res = await fetch(editing ? `/api/admin/affiliates/${partnerId}` : "/api/admin/affiliates", {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(editing ? payload : { ...payload, code }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(AFFILIATE_ERROR_TEXT[body?.error ?? ""] ?? "Could not save. Try again.");
        return;
      }
      if (editing) {
        setSaved(true);
      } else {
        setName("");
        setCode("");
        setCodeEdited(false);
        setEmail("");
        setPhone("");
        setNote("");
        setSharePercent(bpsToPercentText(AFFILIATE_DEFAULT_SHARE_BPS));
        setNoEnd(false);
        setMonths(String(AFFILIATE_DEFAULT_MONTHS));
      }
      router.refresh();
    } catch {
      setError("Could not save. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${idp}-name`}>Name</Label>
          <Input
            id={`${idp}-name`}
            value={name}
            maxLength={AFFILIATE_NAME_MAX}
            placeholder="Priya (SDG Residency group)"
            onChange={(e) => {
              setName(e.target.value);
              if (!editing && !codeEdited) setCode(suggestAffiliateCode(e.target.value));
            }}
            className="mt-1"
            required
          />
        </div>
        {editing ? null : (
          <div>
            <Label htmlFor={`${idp}-code`}>Link code</Label>
            <div className="mt-1 flex items-center gap-1">
              <span aria-hidden="true" className="font-mono text-sm text-muted-foreground">
                /go/
              </span>
              <Input
                id={`${idp}-code`}
                value={code}
                maxLength={AFFILIATE_CODE_MAX}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                aria-describedby={`${idp}-code-hint`}
                onChange={(e) => {
                  setCode(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""));
                  setCodeEdited(true);
                }}
                required
              />
            </div>
            <p id={`${idp}-code-hint`} className="mt-1 text-xs text-muted-foreground">
              Can&apos;t be changed later: it is in every link the partner shares.
            </p>
          </div>
        )}
        <div>
          <Label htmlFor={`${idp}-email`}>
            Email <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Input
            id={`${idp}-email`}
            type="email"
            inputMode="email"
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1"
          />
        </div>
        <div>
          <Label htmlFor={`${idp}-phone`}>
            Phone <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Input
            id={`${idp}-phone`}
            type="tel"
            inputMode="tel"
            autoComplete="off"
            placeholder="+919876543210"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className="mt-1"
          />
        </div>
      </div>

      <fieldset className="space-y-3 rounded-md border p-3">
        <legend className="px-1 text-sm font-medium">Terms for stores that sign up from now on</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor={`${idp}-share`}>Share of each payment, excl. GST (%)</Label>
            <Input
              id={`${idp}-share`}
              inputMode="decimal"
              value={sharePercent}
              aria-describedby={`${idp}-share-hint`}
              onChange={(e) => setSharePercent(e.target.value)}
              className="mt-1"
              required
            />
            <p id={`${idp}-share-hint`} className="mt-1 text-xs text-muted-foreground">
              0.01 to {AFFILIATE_MAX_SHARE_BPS / 100}, up to two decimals.
            </p>
          </div>
          <div>
            <Label htmlFor={`${idp}-months`}>Months from the store&apos;s first payment</Label>
            <Input
              id={`${idp}-months`}
              inputMode="numeric"
              value={noEnd ? "" : months}
              disabled={noEnd}
              aria-describedby={`${idp}-months-hint`}
              onChange={(e) => setMonths(e.target.value.replace(/\D/g, ""))}
              className="mt-1"
            />
            <p id={`${idp}-months-hint`} className="mt-1 text-xs text-muted-foreground">
              1 to {AFFILIATE_MAX_MONTHS}.
            </p>
            <label className="mt-1 flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={noEnd}
                onChange={(e) => setNoEnd(e.target.checked)}
              />
              For as long as the store pays
            </label>
          </div>
        </div>
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {preview ? `Pays ${preview}.` : "Enter a share and a number of months."}
          {editing ? " Stores this partner already brought keep the terms they signed up under." : null}
        </p>
      </fieldset>

      <div>
        <Label htmlFor={`${idp}-note`}>
          Note <span className="font-normal text-muted-foreground">(optional, only admins see it)</span>
        </Label>
        <Input
          id={`${idp}-note`}
          value={note}
          maxLength={AFFILIATE_NOTE_MAX}
          placeholder="Runs the Yelahanka home bakers group"
          onChange={(e) => setNote(e.target.value)}
          className="mt-1"
        />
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
