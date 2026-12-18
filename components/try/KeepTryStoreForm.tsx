"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";
import { useId, useState, type FormEvent } from "react";

import { DetailsConsentText, TermsConsentText } from "@/components/legal/SellerConsent";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { PasswordInput } from "@/components/ui/password-input";
import { HOME_PATH } from "@/lib/home";
import { keepErrorMessage } from "@/lib/try-store-shared";

type Status = "idle" | "saving" | "kept" | "error";

/**
 * "Keep this store" (docs/TRY_STORE.md, Phase 2b): POST /api/try-store/keep, then the
 * owner's setup steps. Signed in → one button for that account; signed out → a short
 * sign-up (name, email, password, terms) or a link to sign in and come back here.
 */
export function KeepTryStoreForm({
  slug,
  storeName,
  signedInAs,
}: {
  slug: string;
  storeName: string;
  signedInAs: { email: string } | null;
}) {
  const router = useRouter();
  const ids = useId();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [acceptedPrivacy, setAcceptedPrivacy] = useState(false);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  // A "Sign in" link next to the error: back to this page (email taken), or plain sign-in after a kept store.
  const [signInHref, setSignInHref] = useState<string | null>(null);

  const signInHere = `/sign-in?callbackUrl=${encodeURIComponent(`/try/keep/${slug}`)}`;
  const busy = status === "saving" || status === "kept";

  async function keep(body: Record<string, unknown>): Promise<boolean> {
    setStatus("saving");
    setError(null);
    setSignInHref(null);
    try {
      const res = await fetch("/api/try-store/keep", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, ...body }),
      });
      if (res.ok) return true;
      const data = (await res.json().catch(() => ({}))) as { error?: string; reason?: string };
      setSignInHref(data.error === "email_in_use" || data.error === "signed_out" ? signInHere : null);
      setError(keepErrorMessage(res.status, data));
    } catch {
      setError("Could not reach us. Check your connection and try again.");
    }
    setStatus("error");
    return false;
  }

  function openSetup() {
    setStatus("kept");
    router.push(HOME_PATH);
    router.refresh();
  }

  async function onSignedIn() {
    if (await keep({ mode: "signed_in" })) openSetup();
  }

  async function onNewAccount(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const normalisedEmail = email.trim().toLowerCase();
    if (!(await keep({ mode: "new", name, email: normalisedEmail, password, acceptedTerms, acceptedPrivacy }))) return;
    try {
      const sign = await signIn("credentials", { email: normalisedEmail, password, redirect: false, callbackUrl: HOME_PATH });
      if (!sign || sign.error) throw new Error("sign-in failed");
      openSetup();
    } catch {
      // The store is theirs already; only the automatic sign-in didn't happen.
      setStatus("error");
      setSignInHref("/sign-in");
      setError("Your store is yours. Sign in with your new email and password to set it up.");
    }
  }

  const messages = (
    <div aria-live="polite">
      {status === "kept" && (
        <p role="status" className="text-sm font-medium text-foreground">
          {storeName} is yours, and your 30-day trial has started. Opening your setup…
        </p>
      )}
      {status === "error" && error && (
        <Notice tone="danger" role="alert">
          {error}
          {signInHref ? (
            <>
              {" "}
              <Link href={signInHref} className="font-semibold underline underline-offset-4">
                Sign in
              </Link>
            </>
          ) : null}
        </Notice>
      )}
    </div>
  );

  if (signedInAs) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-foreground">
          Add {storeName} to your account, <span className="font-semibold break-all">{signedInAs.email}</span>.
        </p>
        <Button type="button" size="lg" className="w-full" disabled={busy} aria-busy={busy} onClick={onSignedIn}>
          {busy ? "Adding your store…" : "Add this store to my account"}
        </Button>
        {messages}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <form onSubmit={onNewAccount} className="space-y-4" aria-busy={busy}>
        <div className="space-y-2">
          <Label htmlFor={`${ids}-name`}>Your name</Label>
          <Input
            id={`${ids}-name`}
            name="name"
            required
            maxLength={120}
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${ids}-email`}>Email</Label>
          <Input
            id={`${ids}-email`}
            name="email"
            type="email"
            required
            maxLength={254}
            autoComplete="email"
            inputMode="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${ids}-password`}>Password</Label>
          <PasswordInput
            id={`${ids}-password`}
            name="password"
            required
            minLength={8}
            maxLength={128}
            autoComplete="new-password"
            aria-describedby={`${ids}-password-hint`}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <p id={`${ids}-password-hint`} className="text-xs text-muted-foreground">
            At least 8 characters, using two of: lowercase, uppercase, digits or symbols.
          </p>
        </div>
        <label htmlFor={`${ids}-terms`} className="flex min-h-11 items-start gap-3 text-sm text-foreground">
          <input
            id={`${ids}-terms`}
            name="acceptedTerms"
            type="checkbox"
            required
            className="mt-0.5 h-5 w-5 shrink-0 accent-primary"
            checked={acceptedTerms}
            onChange={(e) => setAcceptedTerms(e.target.checked)}
          />
          <span>
            <TermsConsentText />
          </span>
        </label>
        <label htmlFor={`${ids}-privacy`} className="flex min-h-11 items-start gap-3 text-sm text-foreground">
          <input
            id={`${ids}-privacy`}
            name="acceptedPrivacy"
            type="checkbox"
            required
            className="mt-0.5 h-5 w-5 shrink-0 accent-primary"
            checked={acceptedPrivacy}
            onChange={(e) => setAcceptedPrivacy(e.target.checked)}
          />
          <span>
            <DetailsConsentText />
          </span>
        </label>
        <Button type="submit" size="lg" className="w-full" disabled={busy} aria-busy={busy}>
          {busy ? "Keeping your store…" : "Keep this store"}
        </Button>
        {messages}
      </form>
      <p className="border-t pt-4 text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link href={signInHere} className="inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-4">
          Sign in to add this store
        </Link>
      </p>
    </div>
  );
}
