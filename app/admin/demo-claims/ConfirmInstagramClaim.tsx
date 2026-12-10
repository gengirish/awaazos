"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";

/** /admin/demo-claims: enter the code from the DM and confirm it came from the store's account. */
export function ConfirmInstagramClaim({ id, handle, attemptsLeft }: { id: string; handle: string; attemptsLeft: number }) {
  const router = useRouter();
  const codeId = useId();
  const checkId = useId();
  const [code, setCode] = useState("");
  const [fromStore, setFromStore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/demo-claims/${encodeURIComponent(id)}/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, fromStoreAccount: fromStore }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; reason?: string };
      if (!res.ok) {
        setError(
          body.reason ??
            (res.status === 410
              ? "This request can no longer be confirmed (expired or too many wrong codes)."
              : res.status === 404
                ? "This request is gone: the store was claimed, expired or removed."
                : "Could not confirm. Try again."),
        );
        return;
      }
      setDone(true);
      router.refresh();
    } catch {
      setError("No connection. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <p role="status" className="mt-3 text-sm font-medium text-foreground">
        Confirmed. The merchant can now finish the claim.
      </p>
    );
  }

  return (
    <form onSubmit={onSubmit} className="mt-3 space-y-3" noValidate>
      <div className="w-full sm:w-64">
        <Label htmlFor={codeId}>Code from the DM</Label>
        <Input
          id={codeId}
          autoComplete="off"
          autoCapitalize="characters"
          placeholder="AWZ-XXXXXX"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          disabled={busy}
        />
        <p className="mt-1 text-xs text-muted-foreground">{attemptsLeft} tries left.</p>
      </div>
      <label htmlFor={checkId} className="flex min-h-11 items-center gap-3 text-sm">
        <input
          id={checkId}
          type="checkbox"
          className="h-5 w-5"
          checked={fromStore}
          onChange={(e) => setFromStore(e.target.checked)}
          disabled={busy}
        />
        The DM came from {handle || "the store's Instagram account"}
      </label>
      {error ? (
        <Notice role="alert" tone="danger">
          {error}
        </Notice>
      ) : null}
      <Button type="submit" disabled={busy || !fromStore || code.trim().length < 6}>
        {busy ? "Confirming…" : "Confirm claim"}
      </Button>
    </form>
  );
}
