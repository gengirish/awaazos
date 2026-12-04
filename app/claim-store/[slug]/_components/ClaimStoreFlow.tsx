"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { BRAND_NAME } from "@/lib/brand";
import { formatIstDateTime } from "@/lib/datetime";
import { atHandle, maskedWhatsapp, MAX_CODE_ATTEMPTS, type ClaimMethod } from "@/lib/demo-claim-verify";
import type { ClaimStatus } from "@/lib/demo-claim-verify-server";
import { HOME_PATH } from "@/lib/home";

const ERRORS: Record<string, string> = {
  rate_limited: "Too many codes asked for. Wait an hour and try again.",
  send_failed: "We couldn't send the WhatsApp code. Try again in a minute, or use Instagram.",
  method_unavailable: "That way of checking isn't available for this store.",
  wrong_code: "That code is not right.",
  locked: `Too many wrong codes. Ask for a new one.`,
  expired: "That code has expired. Ask for a new one.",
  expired_or_locked: "That code can't be used any more. Ask for a new one.",
  no_pending_code: "Ask for a code first.",
  not_verified: "Check that the store is yours first.",
  not_allowed: "This account can't claim stores.",
  not_found: "This store can no longer be claimed.",
};

const METHOD_LABEL: Record<ClaimMethod, string> = {
  whatsapp_otp: "Get a code on WhatsApp",
  instagram_code: "Send us a DM on Instagram",
};

type Step =
  | { kind: "choose" }
  | { kind: "otp"; targetLast4: string | null; expiresAt: string }
  | { kind: "instagram"; code: string | null; expiresAt: string }
  | { kind: "verified" };

function initialStep(s: ClaimStatus): Step {
  const v = s.verification;
  if (!v) return { kind: "choose" };
  if (v.state === "verified") return { kind: "verified" };
  if (v.state === "pending" && v.method === "whatsapp_otp") {
    return { kind: "otp", targetLast4: v.targetLast4, expiresAt: v.expiresAt };
  }
  // The Instagram code was shown once; after a reload we can say it's waiting, not show it again.
  if (v.state === "pending" && v.method === "instagram_code") return { kind: "instagram", code: null, expiresAt: v.expiresAt };
  return { kind: "choose" };
}

/**
 * Pick a method → WhatsApp: enter the 6-digit code; Instagram: DM the code and
 * wait for our team → claim. Every answer comes from /api/claim-store/[slug]/**.
 */
export function ClaimStoreFlow({ initial, signedInAs }: { initial: ClaimStatus; signedInAs: string }) {
  const router = useRouter();
  const codeId = useId();
  const hintId = useId();
  const [step, setStep] = useState<Step>(() => initialStep(initial));
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const base = `/api/claim-store/${encodeURIComponent(initial.slug)}`;
  const ours = atHandle(initial.ourInstagram);
  const theirs = atHandle(initial.storeInstagram);

  async function call(path: string, body?: unknown): Promise<{ ok: boolean; json: Record<string, unknown> }> {
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const key = typeof json.error === "string" ? json.error : "";
      setError(typeof json.reason === "string" ? json.reason : (ERRORS[key] ?? "Something went wrong. Try again."));
      if (key === "locked" || key === "expired" || key === "expired_or_locked") setStep({ kind: "choose" });
    }
    return { ok: res.ok, json };
  }

  async function run(fn: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await fn();
    } catch {
      setError("No connection. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const start = (method: ClaimMethod) =>
    run(async () => {
      const { ok, json } = await call("/start", { method });
      if (!ok) return;
      const d = json.data as { targetLast4: string | null; expiresAt: string; instagramCode: string | null };
      setCode("");
      setStep(
        method === "whatsapp_otp"
          ? { kind: "otp", targetLast4: d.targetLast4, expiresAt: d.expiresAt }
          : { kind: "instagram", code: d.instagramCode, expiresAt: d.expiresAt },
      );
    });

  const verify = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const { ok } = await call("/verify", { code });
      if (ok) setStep({ kind: "verified" });
    });
  };

  const checkInstagram = () =>
    run(async () => {
      const { ok, json } = await call("");
      if (!ok) return;
      const s = json.data as ClaimStatus;
      if (s.verification?.state === "verified") setStep({ kind: "verified" });
      else if (s.verification?.state !== "pending") setStep({ kind: "choose" });
      else setError(`Not confirmed yet. Our team checks DMs to ${ours || "our account"} by hand; try again later.`);
    });

  const complete = () =>
    run(async () => {
      const { ok } = await call("/complete", {});
      if (!ok) return;
      router.push(HOME_PATH);
      router.refresh();
    });

  return (
    <Card>
      <CardHeader>
        <h1 className="text-2xl font-semibold leading-none tracking-tight">Is {initial.storeName} yours?</h1>
        <CardDescription>
          This store was set up as a demo from your public posts. Show us it&apos;s your business and it&apos;s yours to
          run on {BRAND_NAME}. Unclaimed, it closes on {formatIstDateTime(initial.expiresAt)}.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-xs text-muted-foreground">
          Signed in as <span className="font-medium text-foreground">{signedInAs}</span>. The store will move to this
          account.
        </p>

        <div aria-live="polite" className="space-y-4">
          {step.kind === "choose" ? (
            <fieldset className="space-y-3">
              <legend className="text-sm font-medium">How should we check?</legend>
              {initial.methods.map((m) => (
                <div key={m.method} className="space-y-1">
                  <Button
                    type="button"
                    variant={m.method === "whatsapp_otp" ? "default" : "outline"}
                    className="w-full"
                    disabled={!m.available || busy}
                    onClick={() => void start(m.method)}
                  >
                    {METHOD_LABEL[m.method]}
                  </Button>
                  {m.available ? (
                    <p className="text-xs text-muted-foreground">
                      {m.method === "whatsapp_otp"
                        ? "We send a 6-digit code to the WhatsApp number saved on the store."
                        : `You send a short code from ${theirs || "the store's Instagram"} to ${ours}. Our team confirms it, usually within a day.`}
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">{m.reason}</p>
                  )}
                </div>
              ))}
              {initial.methods.every((m) => !m.available) ? (
                <p className="text-sm text-muted-foreground">
                  Neither way of checking works for this store yet. Reply to the message that brought you here and
                  we&apos;ll help.
                </p>
              ) : null}
            </fieldset>
          ) : null}

          {step.kind === "otp" ? (
            <form onSubmit={verify} className="space-y-3" noValidate>
              <div className="space-y-2">
                <Label htmlFor={codeId}>Code sent to {maskedWhatsapp(step.targetLast4)}</Label>
                <Input
                  id={codeId}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  enterKeyHint="go"
                  maxLength={7}
                  aria-describedby={hintId}
                  autoFocus
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  disabled={busy}
                />
                <p id={hintId} className="text-xs text-muted-foreground">
                  6 digits, valid until {formatIstDateTime(step.expiresAt)}. {MAX_CODE_ATTEMPTS} tries.
                </p>
              </div>
              <Button type="submit" className="w-full" disabled={busy || code.replace(/\D/g, "").length !== 6}>
                {busy ? "Checking…" : "Check code"}
              </Button>
              <Button type="button" variant="ghost" className="w-full" disabled={busy} onClick={() => setStep({ kind: "choose" })}>
                Send a new code or use another way
              </Button>
            </form>
          ) : null}

          {step.kind === "instagram" ? (
            <div className="space-y-3">
              {step.code ? (
                <>
                  <p className="text-sm">
                    From <span className="font-medium">{theirs}</span>, send this code as a DM to{" "}
                    <span className="font-medium">{ours}</span>:
                  </p>
                  <p className="rounded-md border bg-muted px-4 py-3 text-center font-mono text-2xl font-semibold tracking-widest">
                    {step.code}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Valid until {formatIstDateTime(step.expiresAt)}. We show it only once: note it down. Our team
                    confirms it by hand, then you can finish here.
                  </p>
                </>
              ) : (
                <p className="text-sm">
                  Your Instagram code is waiting for our team (valid until {formatIstDateTime(step.expiresAt)}). If you
                  haven&apos;t sent it yet and lost it, ask for a new one.
                </p>
              )}
              <Button type="button" className="w-full" disabled={busy} onClick={() => void checkInstagram()}>
                {busy ? "Checking…" : "I've sent it: check now"}
              </Button>
              <Button type="button" variant="ghost" className="w-full" disabled={busy} onClick={() => setStep({ kind: "choose" })}>
                Get a new code or use another way
              </Button>
            </div>
          ) : null}

          {step.kind === "verified" ? (
            <div className="space-y-3">
              <p className="text-sm">
                Checked: {initial.storeName} is yours. Claiming starts your free trial and hides the sample orders.
                Then setup asks for your own UPI ID or payment details: nothing is switched on for you.
              </p>
              <Button type="button" className="w-full" disabled={busy} onClick={() => void complete()}>
                {busy ? "Claiming…" : "Claim my store"}
              </Button>
            </div>
          ) : null}
        </div>

        {error ? (
          <Notice role="alert" aria-live="assertive" tone="danger">
            {error}
          </Notice>
        ) : null}

        <Link
          href={`/s/${initial.slug}`}
          className="inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline"
        >
          Back to the store
        </Link>
      </CardContent>
    </Card>
  );
}
