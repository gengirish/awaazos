"use client";

import { useState } from "react";
import { Download, Loader2 } from "lucide-react";

import { Notice } from "@/components/ui/notice";

const ROW_CLASS =
  "flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left ring-inset transition-colors hover:bg-muted/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait";

const FAILED: Record<number, string> = {
  429: "You've downloaded your data several times this hour. Try again in an hour.",
  413: "Your data is too big to download here. Email us and we'll send it to you.",
};
const GENERIC_FAILURE = "Couldn't prepare your data. Check your connection and try again.";

function fileNameFrom(res: Response): string {
  const header = res.headers.get("Content-Disposition") ?? "";
  return /filename="([^"]+)"/.exec(header)?.[1] ?? "data.zip";
}

/**
 * Settings → Account → Download my data: the in-app way to use the DPDP right
 * to access. Saves the ZIP from `GET /api/me/export` (rules in
 * `lib/data-export.ts`): the login, and every store this person owns as
 * spreadsheets.
 */
export function DownloadDataButton() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function download() {
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      const res = await fetch("/api/me/export", { cache: "no-store" });
      if (!res.ok) {
        setError(FAILED[res.status] ?? GENERIC_FAILURE);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileNameFrom(res);
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Give the browser a moment to start the save before the address goes.
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setDone(true);
    } catch {
      setError(GENERIC_FAILURE);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <button type="button" className={ROW_CLASS} onClick={download} disabled={busy} aria-busy={busy}>
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted text-foreground">
          {busy ? (
            <Loader2 className="h-5 w-5 motion-safe:animate-spin" aria-hidden="true" />
          ) : (
            <Download className="h-5 w-5" aria-hidden="true" />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold text-foreground">
            {busy ? "Preparing your file…" : "Download my data"}
          </span>
          <span className="block text-sm text-muted-foreground">
            Orders, items, bills and settings, as spreadsheets in a ZIP file
          </span>
        </span>
      </button>
      <p role="status" className="sr-only">
        {done ? "Your data file has downloaded." : ""}
      </p>
      {error ? (
        <div className="px-4 pb-3">
          <Notice tone="danger" role="alert">
            {error}
          </Notice>
        </div>
      ) : null}
    </div>
  );
}
