"use client";

import { Mail } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";

type Status = { tone: "ok" | "error"; text: string } | null;

const RETRY = "Couldn't do that just now. Try again in a minute, or write to us.";

/** Read the terms, tick, accept (POST /api/partner/terms). Refreshes the page on success. */
export function PartnerTermsAccept({ version }: { version: string }) {
  const router = useRouter();
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  async function accept() {
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/partner/terms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version }),
      });
      if (res.status === 409) {
        setStatus({ tone: "error", text: "These terms were just updated. Reload the page and read the new version." });
        return;
      }
      if (!res.ok) {
        setStatus({ tone: "error", text: RETRY });
        return;
      }
      router.refresh();
    } catch {
      setStatus({ tone: "error", text: RETRY });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 space-y-3">
      <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm text-foreground">
        <input
          type="checkbox"
          className="mt-1 h-5 w-5 shrink-0 accent-primary"
          checked={agreed}
          onChange={(e) => setAgreed(e.target.checked)}
        />
        <span>I have read the partner terms (version {version}) and I accept them.</span>
      </label>
      <Button type="button" disabled={!agreed || busy} onClick={accept} aria-busy={busy}>
        {busy ? "Saving…" : "Accept the partner terms"}
      </Button>
      {status ? (
        <Notice tone="danger" role="alert">
          {status.text}
        </Notice>
      ) : null}
    </div>
  );
}

/** "Email me a copy" (POST /api/partner/terms/email), to the account's own address. */
export function PartnerTermsEmailButton() {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  async function send() {
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/partner/terms/email", { method: "POST" });
      if (res.status === 429) {
        setStatus({ tone: "error", text: "We've sent it a few times today. Check your inbox and spam folder, or try tomorrow." });
        return;
      }
      const json = (await res.json().catch(() => null)) as { data?: { emailed?: boolean } } | null;
      if (res.ok && json?.data?.emailed) setStatus({ tone: "ok", text: "Sent. Check your inbox." });
      else setStatus({ tone: "error", text: RETRY });
    } catch {
      setStatus({ tone: "error", text: RETRY });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={send} aria-busy={busy}>
        <Mail className="h-4 w-4" aria-hidden="true" />
        {busy ? "Sending…" : "Email me a copy"}
      </Button>
      <p aria-live="polite" className={status?.tone === "error" ? "text-sm text-destructive" : "text-sm text-success"}>
        {status?.text ?? ""}
      </p>
    </div>
  );
}
