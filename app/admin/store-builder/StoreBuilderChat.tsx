"use client";

import { AlertTriangle, ExternalLink, ImagePlus, Loader2, Plus, Send, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { formatIstDate, formatIstDateTime } from "@/lib/datetime";
import { downscaleImage } from "@/lib/image-downscale";

/** One row of GET /api/admin/store-builder/drafts (listStoreDraftsOp). */
export type DraftListItem = {
  draft_id: string;
  revision: number;
  status: "open" | "committed" | "discarded" | "expired";
  store_name: string | null;
  item_count: number;
  preview_url: string | null;
  expires_at: string;
  updated_at: string;
  committed: boolean;
};

/** A draft as the service returns it (DraftResult, + approval_status on GET). */
type DraftResult = {
  draft_id: string;
  revision: number;
  status: DraftListItem["status"];
  summary: string;
  open_questions: { path: string; severity: string; question: string }[];
  preview_url: string | null;
  expires_at: string;
  item_count: number;
  items_without_price: number;
  approval_status?: string;
  text_ignored?: boolean;
};

type ThreadEntry =
  | { kind: "user"; id: number; text: string; thumbs: string[] }
  | { kind: "draft"; id: number; result: DraftResult }
  | { kind: "note"; id: number; tone: "info" | "success"; text: string; link?: { href: string; label: string } };

type ApiError = { error?: string; message?: string; retryAfterSec?: number };

const ACCEPT = "image/jpeg,image/png,image/webp";
const NEW_TEXT_MAX = 8000;
const FOLLOW_UP_TEXT_MAX = 1000;

const STATUS_LABEL: Record<DraftListItem["status"], string> = {
  open: "Open",
  committed: "Store created",
  discarded: "Discarded",
  expired: "Expired",
};

function errorMessage(status: number, body: ApiError): string {
  if (body.message) return body.message;
  if (status === 413) return "That message is too big to send. Send fewer photos at a time.";
  if (status === 429) return "Too many tries. Wait a minute and try again.";
  if (status === 400) return "That could not be read. Check the message and try again.";
  if (status === 404) return "This draft is gone. Pick another one or start a new draft.";
  return "Something went wrong. Try again.";
}

/** The store name as the summary states it ("Store: …"). */
function storeNameOf(r: DraftResult): string {
  const line = r.summary.split("\n").find((l) => l.startsWith("Store: "));
  const name = line?.slice(7).trim();
  return name && name !== "(no name yet)" ? name : "Unnamed store";
}

/**
 * The summary without what the card already shows on its own: the id line, the question list
 * (shown first, boxed) and the preview link. Display only; falls back to the full text.
 */
function summaryBody(r: DraftResult): string {
  const lines = r.summary.split("\n");
  const out: string[] = [];
  let inQuestions = false;
  for (const [i, line] of lines.entries()) {
    if (i === 0 && line.startsWith("Store draft ")) continue;
    if (line.startsWith("Needs an answer (")) {
      inQuestions = true;
      continue;
    }
    if (inQuestions && line.startsWith("- ")) continue;
    inQuestions = false;
    if (line.startsWith("Preview: ")) continue;
    out.push(line);
  }
  return out.length > 0 ? out.join("\n") : r.summary;
}

async function fileToBase64(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("read failed"));
    reader.readAsDataURL(file);
  });
  return dataUrl.slice(dataUrl.indexOf(",") + 1);
}

/**
 * /admin/store-builder chat. The thread is a view kept in this component only: the draft and
 * its revisions on the server are the source of truth, so after a reload a draft shows its
 * current summary, not the old messages.
 */
export function StoreBuilderChat({
  initialDrafts,
  maxImages,
  maxImageBytes,
  maxBodyBytes,
}: {
  initialDrafts: DraftListItem[];
  maxImages: number;
  maxImageBytes: number;
  maxBodyBytes: number;
}) {
  const textId = useId();
  const fileId = useId();
  const hintId = useId();
  const nextId = useRef(1);
  const threadEnd = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const [drafts, setDrafts] = useState<DraftListItem[]>(initialDrafts);
  const [current, setCurrent] = useState<DraftResult | null>(null);
  const [threads, setThreads] = useState<Record<string, ThreadEntry[]>>({});
  const [newThread, setNewThread] = useState<ThreadEntry[]>([]);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<{ file: File; url: string }[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [approvalUrl, setApprovalUrl] = useState<{ url: string; revision: number } | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);

  const thread = current ? (threads[current.draft_id] ?? []) : newThread;
  const isOpen = current?.status === "open";
  const creating = !current || !isOpen;
  const textMax = creating ? NEW_TEXT_MAX : FOLLOW_UP_TEXT_MAX;

  useEffect(() => {
    threadEnd.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [thread.length]);

  const id = () => nextId.current++;

  function push(draftId: string | null, ...entries: ThreadEntry[]) {
    if (!draftId) {
      setNewThread((t) => [...t, ...entries]);
      return;
    }
    setThreads((all) => ({ ...all, [draftId]: [...(all[draftId] ?? []), ...entries] }));
  }

  async function refreshList() {
    try {
      const res = await fetch("/api/admin/store-builder/drafts", { cache: "no-store" });
      if (res.ok) setDrafts(((await res.json()) as { data: DraftListItem[] }).data);
    } catch {
      // The list is a convenience; the next action refreshes it again.
    }
  }

  async function loadDraft(draftId: string): Promise<DraftResult | null> {
    const res = await fetch(`/api/admin/store-builder/drafts/${encodeURIComponent(draftId)}`, { cache: "no-store" });
    const body = (await res.json().catch(() => ({}))) as { data?: DraftResult } & ApiError;
    if (!res.ok || !body.data) {
      setError(errorMessage(res.status, body));
      return null;
    }
    return body.data;
  }

  async function selectDraft(draftId: string) {
    if (busy) return;
    setError(null);
    setApprovalUrl(null);
    setBusy("Opening the draft…");
    try {
      const d = await loadDraft(draftId);
      if (!d) return;
      setCurrent(d);
      setThreads((all) => (all[draftId]?.length ? all : { ...all, [draftId]: [{ kind: "draft", id: id(), result: d }] }));
    } catch {
      setError("No connection. Try again.");
    } finally {
      setBusy(null);
    }
  }

  function startNew() {
    if (busy) return;
    setCurrent(null);
    setNewThread([]);
    setError(null);
    setApprovalUrl(null);
  }

  function onPickFiles(list: FileList | null) {
    if (!list) return;
    const picked = Array.from(list).filter((f) => ACCEPT.split(",").includes(f.type));
    const room = maxImages - files.length;
    if (picked.length > room) {
      setError(`Up to ${maxImages} photos per message. Send the rest in the next message.`);
    } else if (picked.length < list.length) {
      setError("Only JPEG, PNG or WebP photos can be added.");
    } else {
      setError(null);
    }
    const add = picked.slice(0, Math.max(0, room)).map((file) => ({ file, url: URL.createObjectURL(file) }));
    setFiles((f) => [...f, ...add]);
    if (fileInput.current) fileInput.current.value = "";
  }

  function removeFile(i: number) {
    setFiles((f) => {
      const gone = f[i];
      if (gone) URL.revokeObjectURL(gone.url);
      return f.filter((_, j) => j !== i);
    });
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const message = text.trim();
    if (!message && files.length === 0) {
      setError("Write a message or add a photo first.");
      return;
    }
    if (message.length > textMax) {
      setError(`Keep the message under ${textMax} characters.`);
      return;
    }
    setError(null);
    setApprovalUrl(null);
    setBusy(files.length > 0 ? "Preparing your photos…" : "Sending…");
    try {
      const images: { base64: string; mime_type: "image/jpeg" | "image/png" | "image/webp" }[] = [];
      for (const { file } of files) {
        const small = await downscaleImage(file, { maxWidth: 1600, maxHeight: 1600, type: "image/jpeg", quality: 0.8 });
        if (small.size > maxImageBytes) {
          setError(`"${file.name}" is still larger than ${Math.floor(maxImageBytes / 1_048_576)} MB after shrinking. Use a smaller photo.`);
          return;
        }
        images.push({ base64: await fileToBase64(small), mime_type: small.type as "image/jpeg" | "image/png" | "image/webp" });
      }
      const payload: Record<string, unknown> = {};
      if (message) payload.text = message;
      if (images.length > 0) payload.images = images;
      if (!creating && current) payload.expected_revision = current.revision;
      const json = JSON.stringify(payload);
      if (new Blob([json]).size > maxBodyBytes) {
        setError(`These photos are too big to send together (limit ${Math.floor(maxBodyBytes / 1_000_000)} MB). Send fewer photos at a time.`);
        return;
      }

      setBusy(
        images.length > 0
          ? "Reading your photos. This can take up to a minute."
          : creating
            ? "Building the draft. This can take up to a minute."
            : "Applying your change…",
      );
      const url = creating
        ? "/api/admin/store-builder/drafts"
        : `/api/admin/store-builder/drafts/${encodeURIComponent(current!.draft_id)}/messages`;
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: json });
      const body = (await res.json().catch(() => ({}))) as { data?: DraftResult } & ApiError;
      if (!res.ok || !body.data) {
        setError(errorMessage(res.status, body));
        return;
      }
      const result = body.data;
      const userEntry: ThreadEntry = { kind: "user", id: id(), text: message, thumbs: files.map((f) => f.url) };
      if (creating) {
        setThreads((all) => ({ ...all, [result.draft_id]: [...newThread, userEntry, { kind: "draft", id: id(), result }] }));
        setNewThread([]);
      } else {
        push(result.draft_id, userEntry, { kind: "draft", id: id(), result });
      }
      if (result.text_ignored) {
        push(result.draft_id, {
          kind: "note",
          id: id(),
          tone: "info",
          text: "The photos were read. Text sent with photos is not applied: send a change as its own message.",
        });
      }
      setCurrent(result);
      setText("");
      setFiles([]);
      void refreshList();
    } catch {
      setError("No connection, or the photos could not be prepared. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function askApproval() {
    if (!current || busy) return;
    setError(null);
    setBusy("Making the approval link…");
    try {
      const res = await fetch(`/api/admin/store-builder/drafts/${encodeURIComponent(current.draft_id)}/approval`, {
        method: "POST",
      });
      const body = (await res.json().catch(() => ({}))) as { data?: { approval_url: string; revision: number } } & ApiError;
      if (!res.ok || !body.data) {
        setError(errorMessage(res.status, body));
        return;
      }
      setApprovalUrl({ url: body.data.approval_url, revision: body.data.revision });
      window.open(body.data.approval_url, "_blank", "noopener,noreferrer");
    } catch {
      setError("No connection. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function createStore() {
    if (!current || busy) return;
    setError(null);
    setBusy("Creating the demo store…");
    const draftId = current.draft_id;
    try {
      const res = await fetch(`/api/admin/store-builder/drafts/${encodeURIComponent(draftId)}/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: current.revision }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        data?: { store_url: string; left_out: { name: string; reason: string }[] };
      } & ApiError;
      if (!res.ok || !body.data) {
        setError(
          body.error === "approval_required"
            ? `Revision ${current.revision} is not approved yet (or the approval expired). Press "Ask for approval", approve it on that page, then come back and press "Create store". ${body.message ?? ""}`.trim()
            : errorMessage(res.status, body),
        );
        return;
      }
      const leftOut = body.data.left_out.length;
      push(draftId, {
        kind: "note",
        id: id(),
        tone: "success",
        text: `Demo store created.${leftOut > 0 ? ` ${leftOut} item${leftOut === 1 ? " was" : "s were"} left out (no price, or an example).` : ""} It can't take orders or payments until the seller claims it.`,
        link: { href: body.data.store_url, label: "Open the store" },
      });
      setApprovalUrl(null);
      const d = await loadDraft(draftId);
      if (d) setCurrent(d);
      void refreshList();
    } catch {
      setError("No connection. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function discard() {
    if (!current || busy) return;
    setError(null);
    setBusy("Discarding…");
    const draftId = current.draft_id;
    try {
      const res = await fetch(`/api/admin/store-builder/drafts/${encodeURIComponent(draftId)}`, { method: "DELETE" });
      if (!res.ok) {
        setError(errorMessage(res.status, (await res.json().catch(() => ({}))) as ApiError));
        return;
      }
      push(draftId, { kind: "note", id: id(), tone: "info", text: "Draft discarded. Its photos are deleted." });
      setApprovalUrl(null);
      const d = await loadDraft(draftId);
      if (d) setCurrent(d);
      void refreshList();
    } catch {
      setError("No connection. Try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid gap-6 md:grid-cols-[17rem_1fr]">
      <section aria-labelledby="drafts-heading" className="min-w-0">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 id="drafts-heading" className="text-lg font-semibold text-foreground">
            Your drafts
          </h2>
          <Button type="button" size="sm" variant="outline" onClick={startNew} disabled={Boolean(busy)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            New draft
          </Button>
        </div>
        {drafts.length === 0 ? (
          <EmptyState title="No drafts yet" description="Your first message starts one." />
        ) : (
          <ul className="max-h-72 space-y-2 overflow-y-auto md:max-h-[70dvh]">
            {drafts.map((d) => {
              const selected = current?.draft_id === d.draft_id;
              return (
                <li key={d.draft_id}>
                  <button
                    type="button"
                    onClick={() => void selectDraft(d.draft_id)}
                    disabled={Boolean(busy)}
                    aria-current={selected ? "true" : undefined}
                    className={`min-h-11 w-full rounded-lg border p-3 text-left text-sm shadow-xs transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60 ${
                      selected ? "border-primary bg-muted" : "bg-card"
                    }`}
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 truncate font-medium text-foreground">{d.store_name || "Unnamed store"}</span>
                      <Badge variant={d.status === "open" ? "secondary" : "outline"}>{STATUS_LABEL[d.status]}</Badge>
                    </span>
                    <span className="mt-1 block text-xs text-muted-foreground">
                      Revision {d.revision} · {d.item_count} item{d.item_count === 1 ? "" : "s"}
                      {d.status === "open" ? ` · expires ${formatIstDate(new Date(d.expires_at))}` : ""}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="chat-heading" className="min-w-0 rounded-lg border bg-card p-4 shadow-xs sm:p-5">
        <h2 id="chat-heading" className="text-lg font-semibold text-foreground">
          {current ? storeNameOf(current) : "New draft"}
        </h2>
        {current ? (
          <p className="mt-1 text-sm text-muted-foreground">
            Revision {current.revision} · {STATUS_LABEL[current.status]}
            {current.status === "open" ? ` · expires ${formatIstDateTime(current.expires_at)} IST` : ""}
          </p>
        ) : (
          <p className="mt-1 text-sm text-muted-foreground">
            Paste what you know about the seller (name, area, dishes and prices) or add photos of their profile,
            menu or products.
          </p>
        )}

        <div className="mt-4 space-y-4" aria-busy={busy ? "true" : "false"}>
          {thread.length === 0 && !current ? (
            <EmptyState
              icon={ImagePlus}
              title="Start with a message or a photo"
              description={`Up to ${maxImages} photos per message. You can correct anything afterwards, e.g. "make the brownie box 650".`}
            />
          ) : null}
          {thread.map((entry) => (
            <ThreadItem key={entry.id} entry={entry} />
          ))}
          <div ref={threadEnd} />
        </div>

        <p role="status" aria-live="polite" className="mt-3 min-h-5 text-sm text-muted-foreground">
          {busy ? (
            <span className="inline-flex items-center gap-2">
              <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
              {busy}
            </span>
          ) : null}
        </p>

        {error ? (
          <Notice role="alert" tone="danger" icon className="mt-2">
            {error}
          </Notice>
        ) : null}

        {current && isOpen ? (
          <div className="mt-4 space-y-3 rounded-md border bg-muted/40 p-3">
            <div className="flex flex-wrap gap-3">
              <Button type="button" onClick={() => void askApproval()} disabled={Boolean(busy)}>
                Ask for approval
              </Button>
              <Button type="button" variant="outline" onClick={() => void createStore()} disabled={Boolean(busy)}>
                Create store
              </Button>
              <Button type="button" variant="ghost" onClick={() => setDiscardOpen(true)} disabled={Boolean(busy)}>
                Discard
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">
              &quot;Ask for approval&quot; opens a page in a new tab where you check this revision and press Approve.
              Then come back here and press &quot;Create store&quot;. Any change after approving needs a new
              approval.
            </p>
            {approvalUrl ? (
              <p className="text-sm" role="status">
                Approval page for revision {approvalUrl.revision}:{" "}
                <a
                  href={approvalUrl.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center gap-1 font-medium text-primary underline underline-offset-4"
                >
                  Open the approval page
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </p>
            ) : null}
          </div>
        ) : null}

        <form onSubmit={send} className="mt-4 space-y-3" noValidate>
          <div>
            <Label htmlFor={textId}>{creating ? "Describe the seller" : "Your reply or correction"}</Label>
            <textarea
              id={textId}
              value={text}
              maxLength={textMax}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
              aria-describedby={hintId}
              disabled={Boolean(busy)}
              rows={3}
              className="mt-1 min-h-24 w-full rounded-md border border-input bg-background px-3 py-2 text-base shadow-xs focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60 md:text-sm"
            />
            <p id={hintId} className="mt-1 text-xs text-muted-foreground">
              {creating
                ? "Name, area, what they sell and prices, or just add photos."
                : "One change per message works best, e.g. \"make the brownie box 650\". Photos add products."}{" "}
              Ctrl+Enter sends.
            </p>
          </div>

          {files.length > 0 ? (
            <ul className="flex flex-wrap gap-2" aria-label="Photos to send">
              {files.map((f, i) => (
                <li key={f.url} className="relative">
                  {/* eslint-disable-next-line @next/next/no-img-element -- local object URL preview */}
                  <img src={f.url} alt={`Photo ${i + 1}`} className="h-16 w-16 rounded-md border object-cover" />
                  <button
                    type="button"
                    onClick={() => removeFile(i)}
                    disabled={Boolean(busy)}
                    className="absolute -right-2 -top-2 inline-flex min-h-11 min-w-11 items-center justify-center rounded-full"
                    aria-label={`Remove photo ${i + 1}`}
                  >
                    <span className="inline-flex h-6 w-6 items-center justify-center rounded-full border bg-background shadow-xs">
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={fileInput}
              id={fileId}
              type="file"
              accept={ACCEPT}
              multiple
              className="sr-only"
              onChange={(e) => onPickFiles(e.target.files)}
              disabled={Boolean(busy) || files.length >= maxImages}
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => fileInput.current?.click()}
              disabled={Boolean(busy) || files.length >= maxImages}
              aria-describedby={hintId}
            >
              <ImagePlus className="h-4 w-4" aria-hidden="true" />
              Add photos
            </Button>
            <Button type="submit" disabled={Boolean(busy)}>
              {busy ? (
                <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
              ) : (
                <Send className="h-4 w-4" aria-hidden="true" />
              )}
              {creating ? "Start draft" : "Send"}
            </Button>
            <span className="text-xs text-muted-foreground">
              {files.length}/{maxImages} photos
            </span>
          </div>
        </form>
      </section>

      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="Discard this draft?"
        description="The draft and its photos are deleted. This can't be undone."
        confirmLabel="Discard"
        destructive
        onConfirm={() => void discard()}
      />
    </div>
  );
}

function ThreadItem({ entry }: { entry: ThreadEntry }) {
  if (entry.kind === "user") {
    return (
      <div className="ml-auto max-w-[90%] rounded-lg bg-primary/10 p-3 text-sm text-foreground sm:max-w-[80%]">
        <p className="sr-only">You:</p>
        {entry.text ? <p className="whitespace-pre-wrap break-words">{entry.text}</p> : null}
        {entry.thumbs.length > 0 ? (
          <ul className="mt-2 flex flex-wrap gap-2" aria-label={`${entry.thumbs.length} photo${entry.thumbs.length === 1 ? "" : "s"}`}>
            {entry.thumbs.map((src, i) => (
              <li key={src}>
                {/* eslint-disable-next-line @next/next/no-img-element -- local object URL preview */}
                <img src={src} alt={`Sent photo ${i + 1}`} className="h-14 w-14 rounded-md border object-cover" />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }
  if (entry.kind === "note") {
    return (
      <div
        className={`rounded-lg border p-3 text-sm ${entry.tone === "success" ? "border-success/50 text-foreground" : "text-muted-foreground"}`}
      >
        <p>{entry.text}</p>
        {entry.link ? (
          <a
            href={entry.link.href}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1 font-medium text-primary underline underline-offset-4"
          >
            {entry.link.label}
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        ) : null}
      </div>
    );
  }
  const r = entry.result;
  return (
    <article className="max-w-full rounded-lg border bg-background p-3 text-sm sm:max-w-[90%]" aria-label={`Draft, revision ${r.revision}`}>
      <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
        Draft · revision {r.revision} · {r.item_count} item{r.item_count === 1 ? "" : "s"}
        {r.items_without_price > 0 ? ` · ${r.items_without_price} without a price` : ""}
      </p>
      {r.open_questions.length > 0 ? (
        <div className="mt-2 rounded-md border border-amber-500/60 bg-amber-50 p-3 text-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
          <h3 className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            Check these first ({r.open_questions.length})
          </h3>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {r.open_questions.map((q) => (
              <li key={q.path}>{q.question}</li>
            ))}
          </ul>
          <p className="mt-2 text-xs">Reply below with the answer, e.g. &quot;the cake is 900 a kg&quot;.</p>
        </div>
      ) : null}
      <pre className="mt-2 whitespace-pre-wrap break-words font-sans text-sm text-foreground">{summaryBody(r)}</pre>
      {r.preview_url ? (
        <a
          href={r.preview_url}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-1 inline-flex min-h-11 items-center gap-1 font-medium text-primary underline underline-offset-4"
        >
          Preview the store
          <ExternalLink className="h-4 w-4" aria-hidden="true" />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      ) : null}
    </article>
  );
}
