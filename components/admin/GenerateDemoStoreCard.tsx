"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { ExternalLink, Sparkles } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { RadioOption } from "@/components/ui/radio-option";
import { TRY_CATEGORIES, TRY_CATEGORY_LABEL, TRY_PROMPT_MAX, TRY_PROMPT_MIN, type TryCategory } from "@/lib/try-store-shared";

const FIELD =
  "flex w-full rounded-md border border-input bg-background px-3 text-base ring-offset-background placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60";

type Built = { slug: string; url: string; storeName: string; external_ref: string };

/**
 * /admin/demo-stores/new: an outreach demo store from one description, through the
 * same generator as the public /try page (POST /api/admin/demo-stores/generate).
 * Sample prices are suggested; the store lands in the pipeline like a form-built one.
 */
export function GenerateDemoStoreCard() {
  const ids = useId();
  const [category, setCategory] = useState<TryCategory>("kitchen");
  const [prompt, setPrompt] = useState("");
  const [ref, setRef] = useState("");
  const [contactName, setContactName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [built, setBuilt] = useState<Built | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (prompt.trim().length < TRY_PROMPT_MIN) {
      setError(`Describe the seller in at least ${TRY_PROMPT_MIN} characters.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/demo-stores/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category,
          prompt,
          ...(ref.trim() ? { external_ref: ref.trim() } : {}),
          ...(contactName.trim() ? { contact_name: contactName.trim() } : {}),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { data?: Built; error?: string; message?: string };
      if (res.ok && json.data) {
        setBuilt(json.data);
        return;
      }
      if (res.status === 429) setError("You've reached today's limit for demo stores.");
      else if (json.error === "lead_taken") setError("Someone else already built a store for this seller reference.");
      else setError(json.message ?? "The store couldn't be built. Try again.");
    } catch {
      setError("The store couldn't be built. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (built) {
    return (
      <section aria-labelledby={`${ids}-done`} className="space-y-3 rounded-xl border border-border bg-card p-4">
        <h2 id={`${ids}-done`} className="font-display text-xl font-bold text-foreground">
          {built.storeName} is ready
        </h2>
        <p className="text-sm text-muted-foreground">
          Prices are suggestions: check them on the store before you send it. It&apos;s in the pipeline as{" "}
          <span className="font-mono">{built.external_ref}</span>.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button asChild>
            <a href={built.url} target="_blank" rel="noopener noreferrer">
              Open the store <ExternalLink aria-hidden className="size-4" />
            </a>
          </Button>
          <Button asChild variant="outline">
            <Link href="/admin/demo-stores">Go to the pipeline</Link>
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setBuilt(null);
              setPrompt("");
              setRef("");
              setContactName("");
            }}
          >
            Build another
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section aria-labelledby={`${ids}-title`} className="rounded-xl border border-border bg-card p-4">
      <h2 id={`${ids}-title`} className="font-display text-xl font-bold text-foreground">
        Build from a description
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        One or two sentences about what they sell, where, and when orders close. Prices are suggested; pictures come
        from our drawings.
      </p>
      <form onSubmit={onSubmit} className="mt-4 space-y-4" noValidate aria-busy={busy}>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-foreground">What they sell</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {TRY_CATEGORIES.map((c) => (
              <RadioOption
                key={c}
                size="compact"
                name={`${ids}-category`}
                value={c}
                checked={category === c}
                onChange={() => setCategory(c)}
                label={TRY_CATEGORY_LABEL[c]}
              />
            ))}
          </div>
        </fieldset>
        <div className="space-y-2">
          <Label htmlFor={`${ids}-prompt`}>About the seller</Label>
          <textarea
            id={`${ids}-prompt`}
            className={`${FIELD} min-h-28 py-2`}
            maxLength={TRY_PROMPT_MAX}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Eggless cakes and brownies from Kondapur, chocolate cake ₹650, orders close Friday"
            disabled={busy}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor={`${ids}-ref`}>Seller reference (optional)</Label>
            <Input id={`${ids}-ref`} value={ref} onChange={(e) => setRef(e.target.value)} placeholder="meera-bakes-kondapur" disabled={busy} />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${ids}-contact`}>Their first name (optional)</Label>
            <Input id={`${ids}-contact`} value={contactName} onChange={(e) => setContactName(e.target.value)} disabled={busy} />
          </div>
        </div>
        {error ? (
          <Notice tone="danger" role="alert">
            {error}
          </Notice>
        ) : null}
        <Button type="submit" disabled={busy}>
          <Sparkles aria-hidden className="size-4" />
          {busy ? "Building the store…" : "Build the store"}
        </Button>
      </form>
    </section>
  );
}
