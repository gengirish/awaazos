"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";

const NAME_MAX = 60;

/** /admin/mcp-keys: make a key, then show it once with a copy button. */
export function McpKeyCreate({ disabled }: { disabled: boolean }) {
  const router = useRouter();
  const nameId = useId();
  const hintId = useId();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ key: string; name: string } | null>(null);
  const [copied, setCopied] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const value = name.trim();
    if (!value) {
      setError("Give the key a name, such as the agent or laptop it is for.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/admin/mcp-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: value }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string; data?: { key: string } };
      if (!res.ok || !body.data) {
        setError(
          body.error === "quota_exceeded" && body.message
            ? body.message
            : res.status === 400
              ? `Use a name of 1 to ${NAME_MAX} characters.`
              : res.status === 429
                ? "Too many tries. Wait a minute and try again."
                : "Could not make the key. Try again.",
        );
        return;
      }
      setMade({ key: body.data.key, name: value });
      setName("");
      setCopied(false);
      router.refresh();
    } catch {
      setError("No connection. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function copy(key: string) {
    try {
      await navigator.clipboard.writeText(key);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-3" noValidate>
        <div className="w-full sm:w-72">
          <Label htmlFor={nameId}>Key name</Label>
          <Input
            id={nameId}
            autoComplete="off"
            maxLength={NAME_MAX}
            className="mt-1"
            aria-describedby={hintId}
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={busy || disabled}
          />
          <p id={hintId} className="mt-1 text-xs text-muted-foreground">
            Where you will use it, e.g. &quot;Claude on my laptop&quot;.
          </p>
        </div>
        <Button type="submit" disabled={busy || disabled}>
          {busy ? "Making…" : "Make key"}
        </Button>
      </form>
      {error ? (
        <Notice role="alert" tone="danger">
          {error}
        </Notice>
      ) : null}
      {made ? (
        <div className="space-y-2" role="status">
          <p className="text-sm font-medium text-foreground">Your new key &quot;{made.name}&quot;:</p>
          <p className="break-all rounded-md bg-muted px-3 py-2 font-mono text-xs">{made.key}</p>
          <Notice tone="warning">
            Copy it now: you won&apos;t see this key again. Anyone who has it can build demo stores in your name, so
            keep it out of chats and screenshots. If it leaks, revoke it below and make a new one.
          </Notice>
          <div className="flex flex-wrap gap-3">
            <Button type="button" size="sm" onClick={() => void copy(made.key)}>
              {copied ? "Copied" : "Copy key"}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setMade(null)}>
              I&apos;ve saved it, hide
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Revoke one key, after a confirm. */
export function McpKeyRevoke({ keyId, label }: { keyId: string; label: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/mcp-keys/${encodeURIComponent(keyId)}`, { method: "DELETE" });
      if (!res.ok) {
        setError(res.status === 404 ? "Already gone. Refresh the page." : "Could not revoke it. Try again.");
        return;
      }
      router.refresh();
    } catch {
      setError("No connection. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setOpen(true)}>
        Revoke
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Revoke the key "${label}"?`}
        description="Any agent using it is refused from its next call. Drafts and demo stores it made stay. This can't be undone."
        confirmLabel="Revoke key"
        destructive
        onConfirm={() => void run()}
      />
    </div>
  );
}
