"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { editErrorMessage, TRY_MAX_RUPEES } from "@/lib/try-store-shared";

export type EditFormItem = { id: string; name: string; rupees: string; preorder: boolean };

type Status = "idle" | "saving" | "saved" | "error";

/** "1,200", "₹ 650" → 1200 / 650; anything else (decimals, 0, too high) → null. */
function wholeRupees(text: string): number | null {
  const digits = text.replace(/[\s,₹]/g, "");
  if (!/^\d{1,7}$/.test(digits)) return null;
  const n = Number(digits);
  return n >= 1 && n <= TRY_MAX_RUPEES ? n : null;
}

const PRICE_HINT = `Whole rupees, ₹1 to ₹${TRY_MAX_RUPEES.toLocaleString("en-IN")}`;

/**
 * "Edit name and prices" on a store made at /try (docs/TRY_STORE.md, Phase 2c): the store
 * name and every item's sample price, then back to the store. POST /api/try-store/edit.
 */
export function EditTryStoreForm({
  slug,
  storeName,
  nameMax,
  items,
  itemsWord,
}: {
  slug: string;
  storeName: string;
  nameMax: number;
  items: EditFormItem[];
  /** "dishes" / "products" (lib/store-vocabulary.ts). */
  itemsWord: string;
}) {
  const router = useRouter();
  const ids = useId();
  const [name, setName] = useState(storeName);
  const [prices, setPrices] = useState<Record<string, string>>(() =>
    Object.fromEntries(items.map((i) => [i.id, i.rupees])),
  );
  const [touched, setTouched] = useState(false);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const busy = status === "saving" || status === "saved";
  const storeHref = `/s/${encodeURIComponent(slug)}`;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setTouched(true);
    const parsed = items.map((i) => ({ id: i.id, rupees: wholeRupees(prices[i.id] ?? "") }));
    const firstBad = parsed.find((p) => p.rupees === null);
    if (!name.trim() || firstBad) {
      document.getElementById(firstBad ? `${ids}-${firstBad.id}` : `${ids}-name`)?.focus();
      return;
    }
    setStatus("saving");
    setError(null);
    try {
      const res = await fetch("/api/try-store/edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, name, prices: parsed }),
      });
      if (res.ok) {
        setStatus("saved");
        router.push(storeHref);
        router.refresh();
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(editErrorMessage(res.status, data));
    } catch {
      setError("Could not reach us. Check your connection and try again.");
    }
    setStatus("error");
  }

  const nameMissing = touched && !name.trim();

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-8" aria-busy={busy}>
      <div className="space-y-2">
        <Label htmlFor={`${ids}-name`}>Store name</Label>
        <Input
          id={`${ids}-name`}
          name="name"
          required
          maxLength={nameMax}
          autoComplete="organization"
          aria-invalid={nameMissing || undefined}
          aria-describedby={`${ids}-name-hint`}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <p id={`${ids}-name-hint`} className={nameMissing ? "text-sm text-destructive" : "text-xs text-muted-foreground"}>
          {nameMissing ? "Give your store a name." : "Buyers see it at the top of your store. Your store link stays the same."}
        </p>
      </div>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium text-foreground">Prices</legend>
        <p className="text-xs text-muted-foreground">
          We suggested sample prices for your {itemsWord}. Change them to what you charge.
        </p>
        <ul className="divide-y rounded-lg border">
          {items.map((item) => {
            const inputId = `${ids}-${item.id}`;
            const bad = touched && wholeRupees(prices[item.id] ?? "") === null;
            return (
              <li key={item.id} className="px-3 py-3">
                <div className="flex items-center justify-between gap-3">
                  <label htmlFor={inputId} className="min-w-0 text-sm text-foreground">
                    <span className="break-words">{item.name}</span>
                    {item.preorder ? (
                      <span className="ml-2 inline-block rounded-sm bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
                        Pre-order
                      </span>
                    ) : null}
                  </label>
                  <div className="relative w-32 shrink-0">
                    <span aria-hidden className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground">
                      ₹
                    </span>
                    <Input
                      id={inputId}
                      name={`price-${item.id}`}
                      inputMode="numeric"
                      autoComplete="off"
                      required
                      maxLength={9}
                      className="pl-7 text-right tabular-nums"
                      aria-invalid={bad || undefined}
                      aria-describedby={bad ? `${inputId}-error` : undefined}
                      value={prices[item.id] ?? ""}
                      onChange={(e) => setPrices((p) => ({ ...p, [item.id]: e.target.value }))}
                    />
                  </div>
                </div>
                {bad ? (
                  <p id={`${inputId}-error`} className="mt-1 text-right text-sm text-destructive">
                    {PRICE_HINT}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      </fieldset>

      <div className="space-y-3">
        <div aria-live="polite">
          {status === "saved" && (
            <p role="status" className="text-sm font-medium text-foreground">
              Saved. Opening your store…
            </p>
          )}
          {status === "error" && error && (
            <Notice tone="danger" role="alert">
              {error}
            </Notice>
          )}
        </div>
        <Button type="submit" size="lg" className="w-full" disabled={busy}>
          {busy ? "Saving…" : "Save changes"}
        </Button>
        <Link
          href={storeHref}
          className="flex min-h-11 items-center justify-center text-sm font-semibold text-primary underline underline-offset-4"
        >
          Back to my store
        </Link>
      </div>
    </form>
  );
}
