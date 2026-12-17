"use client";

import { Check, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type FormEvent } from "react";

import { TurnstileWidget } from "@/components/try/TurnstileWidget";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { RadioOption } from "@/components/ui/radio-option";
import { vocabularyForKind } from "@/lib/store-vocabulary";
import {
  TRY_CATEGORIES,
  TRY_CATEGORY_LABEL,
  TRY_EXAMPLES,
  TRY_PROMPT_MAX,
  TRY_PROMPT_MIN,
  tryErrorMessage,
  type TryCategory,
} from "@/lib/try-store-shared";

/** How long each progress step shows before the next one, while the store is being made. */
const STEP_MS = 7_000;

type Status = "idle" | "making" | "done" | "error";

/**
 * The /try form: a category, one description, Turnstile, then POST /api/try-store and a
 * jump to the new store. Rules and limits live on the server (lib/try-store.ts); this
 * only explains them. The progress steps are paced by time, not reported by the server:
 * the store is made in one request.
 */
export function TryStoreForm({ siteKey }: { siteKey: string | null }) {
  const router = useRouter();
  const ids = useId();
  const [category, setCategory] = useState<TryCategory>("kitchen");
  const [prompt, setPrompt] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [humanCheckFailed, setHumanCheckFailed] = useState(false);
  const [status, setStatus] = useState<Status>("idle");
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const vocab = vocabularyForKind(category === "kitchen" ? "food" : "goods");
  const steps = ["Naming your store", `Adding your ${vocab.items}`, "Opening your pre-order"];

  useEffect(() => {
    if (status !== "making") return;
    const timer = setInterval(() => setStep((s) => Math.min(s + 1, steps.length - 1)), STEP_MS);
    return () => clearInterval(timer);
  }, [status, steps.length]);

  const making = status === "making" || status === "done";
  const tooShort = prompt.trim().length < TRY_PROMPT_MIN;
  const ready = Boolean(siteKey) && !humanCheckFailed;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (making || !token || tooShort) return;
    const turnstileToken = token;
    setToken(null);
    setStatus("making");
    setStep(0);
    setError(null);
    try {
      const res = await fetch("/api/try-store", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category, prompt, turnstileToken }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        data?: { slug?: string };
        error?: string;
        message?: string;
      };
      if (res.ok && body.data?.slug) {
        setStatus("done");
        setStep(steps.length - 1);
        router.push(`/s/${encodeURIComponent(body.data.slug)}`);
        return;
      }
      setError(tryErrorMessage(res.status, body));
      setStatus("error");
    } catch {
      setError("Could not reach us. Check your connection and try again.");
      setStatus("error");
    } finally {
      // A Turnstile token works once; ask for a fresh one whatever happened.
      setResetKey((k) => k + 1);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5" aria-busy={making}>
      <fieldset disabled={making}>
        <legend className="text-sm font-medium text-foreground">What do you sell?</legend>
        <div className="mt-2 grid grid-cols-2 gap-2">
          {TRY_CATEGORIES.map((c) => (
            <RadioOption
              key={c}
              name="category"
              value={c}
              label={TRY_CATEGORY_LABEL[c]}
              checked={category === c}
              onChange={() => setCategory(c)}
            />
          ))}
        </div>
      </fieldset>

      <div>
        <Label htmlFor={`${ids}-prompt`}>Tell us about your business</Label>
        <p id={`${ids}-hint`} className="mt-1 text-sm text-muted-foreground">
          What you make, a price or two, your area and when orders close. English, Hindi or Kannada.
        </p>
        <textarea
          id={`${ids}-prompt`}
          name="prompt"
          required
          minLength={TRY_PROMPT_MIN}
          maxLength={TRY_PROMPT_MAX}
          rows={4}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          disabled={making}
          aria-describedby={`${ids}-hint`}
          className="mt-2 w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 md:text-sm"
        />
        <div className="mt-2">
          <p className="text-sm text-muted-foreground">Or start from an example:</p>
          <ul className="mt-1 flex flex-col gap-2">
            {TRY_EXAMPLES[category].map((example) => (
              <li key={example}>
                <button
                  type="button"
                  disabled={making}
                  onClick={() => setPrompt(example)}
                  className="min-h-11 w-full rounded-xl border border-input bg-background px-3 py-2 text-left text-sm text-foreground outline-hidden hover:border-primary focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                >
                  {example}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <p className="text-sm text-muted-foreground">
        Prices in your store are samples: change them before you share it. Don&apos;t add phone numbers, emails or links;
        we remove them. Your demo store stays up for 7 days.
      </p>

      {siteKey && (
        <TurnstileWidget
          siteKey={siteKey}
          resetKey={resetKey}
          onToken={setToken}
          onError={() => setHumanCheckFailed(true)}
        />
      )}

      <div aria-live="polite">
        {!siteKey && (
          <Notice role="alert">Making stores isn&apos;t available right now. Please come back later.</Notice>
        )}
        {humanCheckFailed && (
          <Notice role="alert">
            We couldn&apos;t check this browser. Reload the page, or try another browser.
          </Notice>
        )}
        {status === "error" && error && (
          <Notice tone="danger" role="alert">
            {error}
          </Notice>
        )}
        {making && (
          <ol className="space-y-2 rounded-lg border bg-card p-4" aria-label="Making your store">
            {steps.map((label, i) => {
              const done = i < step || status === "done";
              const current = i === step && status === "making";
              return (
                <li
                  key={label}
                  className={done || current ? "flex items-center gap-2 text-sm font-medium text-foreground" : "flex items-center gap-2 text-sm text-muted-foreground"}
                  aria-current={current ? "step" : undefined}
                >
                  {done ? (
                    <Check className="size-4 shrink-0 text-success" aria-hidden />
                  ) : current ? (
                    <Loader2 className="size-4 shrink-0 motion-safe:animate-spin" aria-hidden />
                  ) : (
                    <span className="size-4 shrink-0" aria-hidden />
                  )}
                  {label}
                  {done && <span className="sr-only"> (done)</span>}
                </li>
              );
            })}
          </ol>
        )}
      </div>

      {!making && (
        <Button type="submit" size="lg" disabled={!ready || !token || tooShort} className="w-full">
          {ready && !token ? "Checking your browser…" : "Make my store"}
        </Button>
      )}
    </form>
  );
}
