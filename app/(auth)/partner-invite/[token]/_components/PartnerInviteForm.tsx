"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";
import { useState } from "react";

import { DetailsConsentText, TermsConsentText } from "@/components/legal/SellerConsent";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { PasswordInput } from "@/components/ui/password-input";
import { PARTNER_LINK_ERROR_TEXT } from "@/lib/affiliate";
import { BRAND_NAME } from "@/lib/brand";
import { PARTNER_DETAILS_REQUIRED_MESSAGE, TERMS_REQUIRED_MESSAGE } from "@/lib/legal-consent";

const LANDING = "/partner";
const LINK_CLASS = "inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline";

type Props =
  | { mode: "create"; token: string; partnerName: string }
  | { mode: "accept"; token: string; partnerName: string; email: string };

/**
 * "create": signed out — make an account (no store) for the partner page, or sign in and come back.
 * "accept": signed in — one tap links this account.
 */
export function PartnerInviteForm(props: Props) {
  const { mode, token, partnerName } = props;
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [acceptedPrivacy, setAcceptedPrivacy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const callback = encodeURIComponent(`/partner-invite/${token}`);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (mode === "create") {
      if (password !== confirm) {
        setError("Passwords don't match.");
        return;
      }
      if (!acceptedTerms) {
        setError(TERMS_REQUIRED_MESSAGE);
        return;
      }
      if (!acceptedPrivacy) {
        setError(PARTNER_DETAILS_REQUIRED_MESSAGE);
        return;
      }
    }
    setSubmitting(true);
    try {
      const res = await fetch(mode === "create" ? "/api/partner-invite" : "/api/partner-invite/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mode === "create" ? { token, name, email, password, acceptedTerms, acceptedPrivacy } : { token }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; reason?: string; issues?: unknown };
      if (!res.ok) {
        setError(
          json.reason ??
            PARTNER_LINK_ERROR_TEXT[json.error ?? ""] ??
            (json.issues ? "Check your name, email and password, then try again." : "Could not open your partner page. Try again."),
        );
        setSubmitting(false);
        return;
      }
      if (mode === "create") {
        const signedIn = await signIn("credentials", {
          email: email.trim().toLowerCase(),
          password,
          redirect: false,
          callbackUrl: LANDING,
        });
        router.push(signedIn && !signedIn.error ? LANDING : `/sign-in?callbackUrl=${encodeURIComponent(LANDING)}`);
      } else {
        router.push(LANDING);
      }
      router.refresh();
    } catch {
      setError("No connection. Try again.");
      setSubmitting(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <h1 className="text-2xl font-semibold leading-none tracking-tight">Your partner page</h1>
        <CardDescription>
          See the sellers who signed up through your link, what you&apos;ve earned and what we&apos;ve paid you, for{" "}
          <span className="font-medium text-foreground">{partnerName}</span>.{" "}
          {mode === "accept" ? (
            <>
              Open it with <span className="font-medium text-foreground">{props.email}</span>. You&apos;ll sign in with
              this account from now on.
            </>
          ) : (
            <>Make an account to open it. It doesn&apos;t make a store.</>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          {mode === "create" ? (
            <>
              <div className="space-y-2">
                <Label htmlFor="name">Your name</Label>
                <Input
                  id="name"
                  autoComplete="name"
                  required
                  autoFocus
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={submitting}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  required
                  maxLength={254}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={submitting}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">Password</Label>
                <PasswordInput
                  id="password"
                  autoComplete="new-password"
                  minLength={8}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={submitting}
                />
                <p className="text-xs text-muted-foreground">
                  At least 8 characters, using two of: lowercase, uppercase, digits or symbols.
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirm">Confirm password</Label>
                <PasswordInput
                  id="confirm"
                  autoComplete="new-password"
                  enterKeyHint="go"
                  minLength={8}
                  required
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  disabled={submitting}
                />
              </div>
              <label htmlFor="acceptedTerms" className="flex min-h-11 items-start gap-3 text-sm text-foreground">
                <input
                  id="acceptedTerms"
                  type="checkbox"
                  required
                  className="mt-0.5 h-5 w-5 shrink-0 accent-primary"
                  checked={acceptedTerms}
                  onChange={(e) => setAcceptedTerms(e.target.checked)}
                  disabled={submitting}
                />
                <span>
                  <TermsConsentText partner />
                </span>
              </label>
              <label htmlFor="acceptedPrivacy" className="flex min-h-11 items-start gap-3 text-sm text-foreground">
                <input
                  id="acceptedPrivacy"
                  type="checkbox"
                  required
                  className="mt-0.5 h-5 w-5 shrink-0 accent-primary"
                  checked={acceptedPrivacy}
                  onChange={(e) => setAcceptedPrivacy(e.target.checked)}
                  disabled={submitting}
                />
                <span>
                  <DetailsConsentText partner />
                </span>
              </label>
            </>
          ) : null}

          {error ? (
            <Notice role="alert" aria-live="assertive" tone="danger">
              {error}
            </Notice>
          ) : null}

          <Button
            type="submit"
            className="w-full"
            disabled={submitting || (mode === "create" && (!name.trim() || !email.trim() || !password || !confirm))}
          >
            {submitting ? "Opening…" : mode === "create" ? "Create my account" : "Open my partner page"}
          </Button>
        </form>
        {mode === "create" ? (
          <p className="mt-4 text-sm text-muted-foreground">
            Already have an {BRAND_NAME} account?{" "}
            <Link href={`/sign-in?callbackUrl=${callback}`} className={LINK_CLASS}>
              Sign in with it
            </Link>
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
