"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo, useOptimistic, useRef, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";

import { deleteStore, postPipelineAction, PipelineApiError } from "@/components/admin/pipeline/pipeline-api";
import { BulkSendDialog } from "@/components/admin/pipeline/BulkSendDialog";
import { OrdersWaitingBanner } from "@/components/admin/pipeline/OrdersWaitingBanner";
import { StoreList } from "@/components/admin/pipeline/StoreList";
import { TodayQueue } from "@/components/admin/pipeline/TodayQueue";
import { RadioOption } from "@/components/ui/radio-option";
import type { PipelineItem } from "@/lib/demo-pipeline-server";
import type { PainReelLink } from "@/lib/pain-reels";
import {
  fillTemplate,
  isOrdersWaiting,
  needsClaimLink,
  PIPELINE_TILE_LABEL,
  PIPELINE_TILE_ORDER,
  pipelineState,
  pipelineTile,
  SNOOZE_DAYS,
  sortQueue,
  type PipelineArchiveReason,
  type PipelineFacts,
  type PipelineTile,
  type PipelineTileCounts,
} from "@/lib/demo-pipeline";
import { copyText, copyTextLater } from "@/lib/clipboard";
import { instagramDmUrl } from "@/lib/instagram";
import { outreachTemplate, outreachWhatsappUrl } from "@/lib/outreach-message";

const UNDO_MS = 6000;

type PipelineView = "today" | "all";
type PipelineShow = "active" | "archived";

/**
 * This page's URL with some params changed (null removes one). The filters live
 * in the URL (`?status=`, `?view=all`, `?show=archived`) so a link opens the same
 * list and a reload keeps it; defaults leave their param out.
 */
function hrefWith(pathname: string, current: URLSearchParams, changes: Record<string, string | null>): string {
  const params = new URLSearchParams(current);
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) params.delete(key);
    else params.set(key, value);
  }
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/** A change the page shows before the server has answered, and keeps until the next read agrees. */
type Override = {
  facts?: Partial<PipelineFacts>;
  contactName?: string | null;
  contactEmail?: string | null;
  deleted?: boolean;
};

export type PipelineHandlers = {
  /**
   * Opens WhatsApp with `text`, or with "instagram" copies `text` and opens a DM with the seller
   * (ig.me takes no text), making the claim link first if it asks for one. False if it couldn't.
   */
  open: (item: PipelineItem, text: string, channel?: "whatsapp" | "instagram") => Promise<boolean>;
  markSent: (item: PipelineItem, opened: boolean, quiet?: boolean) => void;
  snooze: (item: PipelineItem) => void;
  archive: (item: PipelineItem, reason?: Exclude<PipelineArchiveReason, "stale">) => void;
  restore: (item: PipelineItem) => void;
  remove: (item: PipelineItem) => void;
  saveContact: (item: PipelineItem, contact: { contactName: string; contactEmail: string }) => Promise<boolean>;
  /** Runs the newest toast's Undo, while it is still on screen. */
  undoLast: () => void;
};

export type MessageContext = {
  senderName: string | null;
  senderIsFounder: boolean;
  /** The pain-point Reels a message can link to (lib/pain-reels.ts); empty when none are published. */
  reels?: readonly PainReelLink[];
};

export function templateFor(
  kind: Parameters<typeof outreachTemplate>[0],
  item: PipelineItem,
  sender: MessageContext,
): string {
  const template = outreachTemplate(kind, { ...sender, withClaimLink: Boolean(item.contactEmail) && item.facts.isDemo });
  return fillTemplate(template, {
    firstName: item.contactName,
    storeName: item.name,
    storeUrl: item.storeUrl,
    area: item.area,
  });
}

type Props = {
  /** The stores the status filter lets through (all of them when it is off), filtered on the server. */
  items: PipelineItem[];
  /** Every store's tile, whatever the filter: the tiles always show totals. */
  counts: PipelineTileCounts;
  /** `?status=`, already checked on the server; null = off. */
  status: PipelineTile | null;
  now: Date;
  canDelete: boolean;
  sender: MessageContext;
  /** The server-rendered health row for each store, by id. */
  healthLines: Record<string, ReactNode>;
  isSales: boolean;
};

/**
 * /admin/demo-stores after the page's read. Holds the optimistic changes; every
 * view recomputes status and queue order from them with lib/demo-pipeline.ts, so
 * the tiles and the queue always agree.
 */
export function PipelineClient({
  items: serverItems,
  counts: serverCounts,
  status: serverStatus,
  now,
  canDelete,
  sender,
  healthLines,
  isSales,
}: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [overrides, setOverrides] = useState<Map<string, Override>>(() => new Map());
  // View and archive filter only change what this page shows of the stores it
  // has, so they skip the server: the URL changes in place and useSearchParams follows.
  const view: PipelineView = searchParams.get("view") === "all" ? "all" : "today";
  const show: PipelineShow = searchParams.get("show") === "archived" ? "archived" : "active";
  const setView = useCallback(
    (next: PipelineView) =>
      window.history.replaceState(null, "", hrefWith(pathname, searchParams, { view: next === "all" ? "all" : null })),
    [pathname, searchParams],
  );
  const setShow = (next: PipelineShow) =>
    window.history.replaceState(null, "", hrefWith(pathname, searchParams, { show: next === "archived" ? "archived" : null }));
  // Status changes the server's read: a real navigation, so Back undoes it. The
  // tile shows as pressed straight away, before the stores arrive.
  const [status, setOptimisticStatus] = useOptimistic(serverStatus);
  const [filtering, startFiltering] = useTransition();
  const toggleStatus = (tile: PipelineTile) => {
    const next = status === tile ? null : tile;
    startFiltering(() => {
      setOptimisticStatus(next);
      router.push(hrefWith(pathname, searchParams, { status: next }), { scroll: false });
    });
  };
  const [ordersOnly, setOrdersOnly] = useState(false);
  const [done, setDone] = useState(0);
  const [bulkItems, setBulkItems] = useState<PipelineItem[] | null>(null);
  const undoRef = useRef<{ run: () => void; until: number } | null>(null);
  const requests = useRef(new Map<string, Promise<unknown>>());
  // A link made this visit is used again: each new one emails the seller and voids the last.
  const claimUrls = useRef(new Map<string, string>());

  const items = useMemo(
    () =>
      serverItems.flatMap((item) => {
        const o = overrides.get(item.id);
        if (!o) return [item];
        if (o.deleted) return [];
        return [
          {
            ...item,
            contactName: o.contactName !== undefined ? o.contactName : item.contactName,
            contactEmail: o.contactEmail !== undefined ? o.contactEmail : item.contactEmail,
            facts: { ...item.facts, ...o.facts },
          },
        ];
      }),
    [serverItems, overrides],
  );
  const queue = useMemo(() => sortQueue(items, now), [items, now]);
  const waiting = useMemo(() => queue.filter((i) => isOrdersWaiting(i.facts)), [queue]);

  // The server's totals, moved by this visit's changes to the stores on the page
  // (the only ones it can change), so a send still moves its tile at once.
  const counts = useMemo(() => {
    const c = { ...serverCounts };
    for (const item of serverItems) {
      const o = overrides.get(item.id);
      if (!o) continue;
      const before = pipelineTile(pipelineState(item.facts, now).status);
      const after = o.deleted ? null : pipelineTile(pipelineState({ ...item.facts, ...o.facts }, now).status);
      if (before) c[before] -= 1;
      if (after) c[after] += 1;
    }
    return c;
  }, [serverCounts, serverItems, overrides, now]);

  const isArchived = useCallback((item: PipelineItem) => pipelineState(item.facts, now).status === "archived", [now]);
  const listed = useMemo(
    () => items.filter((item) => (show === "archived" ? isArchived(item) : !isArchived(item))),
    [items, show, isArchived],
  );
  const todayQueue = ordersOnly ? waiting : queue;
  const shownCount = view === "today" ? todayQueue.length : listed.length;
  // The list's filter is the one the server applied; the pressed tile may be ahead of it.
  const filterLabel = serverStatus ? PIPELINE_TILE_LABEL[serverStatus] : null;

  const setOverride = useCallback((id: string, next: Override | undefined) => {
    setOverrides((current) => {
      const copy = new Map(current);
      if (next) copy.set(id, next);
      else copy.delete(id);
      return copy;
    });
  }, []);

  /** Runs `task` once this store's earlier requests have finished, whether or not they worked. */
  const inOrder = useCallback(<T,>(id: string, task: () => Promise<T>): Promise<T> => {
    const run = (requests.current.get(id) ?? Promise.resolve()).then(task, task);
    requests.current.set(id, run);
    return run;
  }, []);

  /**
   * One action: show it, send it, roll back and say so if it fails, then offer
   * Undo for six seconds. Undo is armed before the request goes out, so a quick U
   * takes back this action and never the one before it. A store's requests go one
   * at a time: an undo needs the id its action's answer carries, and it restores a
   * snapshot, so it must not cross with the next action on that store.
   */
  const act = useCallback(
    async (
      item: PipelineItem,
      patch: Override,
      request: () => Promise<{ event_id?: string }>,
      message: string,
      opts: { quiet?: boolean; queueItem?: boolean } = {},
    ) => {
      const before = overrides.get(item.id);
      const applied = { ...before, ...patch, facts: { ...before?.facts, ...patch.facts } };
      setOverride(item.id, applied);
      if (opts.queueItem) setDone((n) => n + 1);

      let eventId: string | undefined;
      let undone = false;
      const undo = () => {
        if (undone) return;
        undone = true;
        if (undoRef.current?.run === undo) undoRef.current = null;
        setOverride(item.id, before);
        if (opts.queueItem) setDone((n) => n - 1);
        inOrder(item.id, async () => {
          // No id: the action itself failed, so there is nothing to take back.
          if (!eventId || !item.ref) return;
          await postPipelineAction(item.ref, { action: "undo", event_id: eventId });
          router.refresh();
        }).catch((err: unknown) => {
          setOverride(item.id, applied);
          if (opts.queueItem) setDone((n) => n + 1);
          toast.error(err instanceof PipelineApiError ? err.message : "Could not undo.");
        });
      };
      undoRef.current = opts.quiet ? null : { run: undo, until: Date.now() + UNDO_MS };

      try {
        ({ event_id: eventId } = await inOrder(item.id, request));
      } catch (err) {
        if (undoRef.current?.run === undo) undoRef.current = null;
        // Taken back already, and it never happened: nothing left to say.
        if (undone) return;
        setOverride(item.id, before);
        if (opts.queueItem) setDone((n) => n - 1);
        toast.error(err instanceof PipelineApiError ? err.message : "That didn't work. Try again.");
        return;
      }
      if (undone || opts.quiet || !eventId || !item.ref) return;
      if (undoRef.current?.run === undo) undoRef.current.until = Date.now() + UNDO_MS;
      toast(message, { duration: UNDO_MS, action: { label: "Undo", onClick: undo } });
    },
    [inOrder, overrides, router, setOverride],
  );

  const handlers: PipelineHandlers = useMemo(
    () => ({
      open: async (item, text, channel = "whatsapp") => {
        // A send is on its way: a quick U mustn't reach back to the action before it.
        undoRef.current = null;
        const wantsLink = needsClaimLink(text);
        if (wantsLink && (!item.ref || !item.contactEmail)) {
          toast.error("Save the seller's email first: the claim link goes to it.");
          return false;
        }
        const ref = item.ref;
        const withLink = async () => {
          if (!wantsLink || !ref) return text;
          const claimUrl =
            claimUrls.current.get(item.id) ?? (await postPipelineAction(ref, { action: "claim_link" })).claim_url ?? "";
          claimUrls.current.set(item.id, claimUrl);
          return text.replaceAll("{claimUrl}", claimUrl);
        };

        if (channel === "instagram") {
          const igHref = instagramDmUrl(item.instagram);
          if (!igHref) {
            toast.error("The saved Instagram handle doesn't look right.");
            return false;
          }
          const filled = withLink();
          // Both start inside the tap: the copy before the new tab takes the focus.
          const copied = wantsLink ? copyTextLater(filled) : copyText(text);
          if (!wantsLink) {
            window.open(igHref, "_blank", "noopener,noreferrer");
          } else {
            const tab = window.open("about:blank", "_blank");
            if (tab) tab.opener = null;
            try {
              await filled;
            } catch (err) {
              tab?.close();
              toast.error(err instanceof PipelineApiError ? err.message : "Could not make the claim link.");
              return false;
            }
            if (tab) tab.location.href = igHref;
            else window.open(igHref, "_blank", "noopener,noreferrer");
          }
          if (await copied) toast.success(`Message copied. Paste it in the chat with @${item.instagram} and tap send.`);
          else toast.error("Couldn't copy the message: select it in the box and copy it, then paste it in Instagram.");
          return true;
        }

        if (!wantsLink) {
          const href = outreachWhatsappUrl(text, item.phone);
          if (!href) {
            toast.error("The saved number doesn't look like a valid mobile number.");
            return false;
          }
          window.open(href, "_blank", "noopener,noreferrer");
          return true;
        }
        // Opened during the tap, or the browser blocks it once we have waited on the network.
        const tab = window.open("about:blank", "_blank");
        if (tab) tab.opener = null;
        try {
          const href = outreachWhatsappUrl(await withLink(), item.phone);
          if (!href) throw new PipelineApiError("The saved number doesn't look like a valid mobile number.");
          if (tab) tab.location.href = href;
          else window.open(href, "_blank", "noopener,noreferrer");
          return true;
        } catch (err) {
          tab?.close();
          toast.error(err instanceof PipelineApiError ? err.message : "Could not make the claim link.");
          return false;
        }
      },
      markSent: (item, opened, quiet) => {
        if (!item.ref) return;
        const ref = item.ref;
        const at = new Date();
        const patch: Partial<PipelineFacts> = item.facts.inviteSentAt || !item.facts.isDemo
          ? { lastNudgeAt: at, nudgeCount: item.facts.nudgeCount + 1, snoozedUntil: null }
          : { inviteSentAt: at, snoozedUntil: null };
        void act(
          item,
          { facts: patch },
          () => postPipelineAction(ref, { action: "sent", opened }),
          `Marked ${item.name} as sent`,
          { quiet, queueItem: true },
        );
      },
      snooze: (item) => {
        if (!item.ref) return;
        const ref = item.ref;
        const until = new Date(Date.now() + SNOOZE_DAYS * 24 * 60 * 60 * 1000);
        void act(
          item,
          { facts: { snoozedUntil: until } },
          () => postPipelineAction(ref, { action: "snooze", days: SNOOZE_DAYS }),
          `Snoozed ${item.name} for ${SNOOZE_DAYS} days`,
          { queueItem: true },
        );
      },
      archive: (item, reason = "manual") => {
        if (!item.ref) return;
        const ref = item.ref;
        void act(
          item,
          { facts: { archivedAt: new Date(), archivedReason: reason } },
          () => postPipelineAction(ref, { action: "archive", reason }),
          `Archived ${item.name}`,
          { queueItem: true },
        );
      },
      restore: (item) => {
        if (!item.ref) return;
        const ref = item.ref;
        void act(
          item,
          { facts: { archivedAt: null, archivedReason: null, restoredAt: new Date() } },
          () => postPipelineAction(ref, { action: "restore" }),
          `Restored ${item.name}`,
        );
      },
      remove: (item) => {
        if (!item.ref) return;
        const ref = item.ref;
        void act(item, { deleted: true }, () => deleteStore(ref), `Deleted ${item.name}`, { queueItem: true });
      },
      saveContact: async (item, contact) => {
        if (!item.ref) return false;
        try {
          await postPipelineAction(item.ref, {
            action: "contact",
            contact_name: contact.contactName.trim(),
            contact_email: contact.contactEmail.trim(),
          });
        } catch (err) {
          toast.error(err instanceof PipelineApiError ? err.message : "Could not save. Check the email.");
          return false;
        }
        const before = overrides.get(item.id);
        setOverride(item.id, {
          ...before,
          contactName: contact.contactName.trim() || null,
          contactEmail: contact.contactEmail.trim().toLowerCase() || null,
        });
        return true;
      },
      undoLast: () => {
        const last = undoRef.current;
        if (last && Date.now() < last.until) {
          toast.dismiss();
          last.run();
        }
      },
    }),
    [act, overrides, setOverride],
  );

  return (
    <>
      {waiting.length > 0 ? (
        <OrdersWaitingBanner
          count={waiting.length}
          active={ordersOnly}
          onToggle={() => {
            setOrdersOnly((on) => !on);
            setView("today");
          }}
        />
      ) : null}

      <section aria-labelledby="summary-heading" className="mb-6">
        <h2 id="summary-heading" className="sr-only">
          Summary
        </h2>
        {/* Each tile is its own on/off filter (tap again to clear), so aria-pressed, as the brief asks. */}
        <ul role="group" aria-label="Filter by status" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {PIPELINE_TILE_ORDER.map((tile) => {
            const pressed = status === tile;
            return (
              <li key={tile}>
                <button
                  type="button"
                  aria-pressed={pressed}
                  data-tile={tile}
                  onClick={() => toggleStatus(tile)}
                  className={`flex min-h-11 w-full flex-col items-start rounded-lg border p-3 text-left shadow-xs transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
                    pressed ? "border-primary bg-primary/10 ring-1 ring-primary" : "bg-card hover:bg-muted"
                  }`}
                >
                  <span className={`text-xs ${pressed ? "font-semibold text-foreground" : "text-muted-foreground"}`}>
                    {PIPELINE_TILE_LABEL[tile]}
                  </span>
                  <span data-count className="mt-1 text-2xl font-bold tabular-nums text-foreground">
                    {counts[tile]}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <div role="tablist" aria-label="Pipeline view" className="mb-4 inline-flex rounded-lg border bg-muted p-1">
        {(
          [
            ["today", "Today"],
            ["all", "All"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            id={`pipeline-tab-${key}`}
            aria-selected={view === key}
            aria-controls="demo-stores"
            onClick={() => setView(key)}
            className={`min-h-11 min-w-20 rounded-md px-4 text-sm font-medium ${
              view === key ? "bg-background text-foreground shadow-xs" : "text-muted-foreground"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <section
        id="demo-stores"
        role="tabpanel"
        aria-labelledby={`pipeline-tab-${view}`}
        aria-busy={filtering}
        className={filtering ? "opacity-60" : undefined}
      >
        {view === "all" ? (
          <fieldset className="mb-4">
            <legend className="sr-only">Show stores</legend>
            <div className="flex flex-wrap gap-2">
              <RadioOption
                size="compact"
                name="pipeline-filter"
                className="min-w-24"
                label="Active"
                checked={show === "active"}
                onChange={() => setShow("active")}
              />
              <RadioOption
                size="compact"
                name="pipeline-filter"
                className="min-w-24"
                label="Archived"
                checked={show === "archived"}
                onChange={() => setShow("archived")}
              />
            </div>
          </fieldset>
        ) : null}

        {filterLabel ? (
          <p data-filter-summary className="mb-4 text-sm text-foreground" aria-live="polite">
            Showing {shownCount} · <span className="font-medium">{filterLabel}</span> ·{" "}
            <Link
              href={hrefWith(pathname, searchParams, { status: null })}
              scroll={false}
              className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-2"
            >
              Clear filter
            </Link>
          </p>
        ) : null}

        {view === "today" ? (
          <TodayQueue
            queue={todayQueue}
            stores={items}
            ordersOnly={ordersOnly}
            filterLabel={filterLabel}
            now={now}
            done={done}
            canDelete={canDelete}
            sender={sender}
            handlers={handlers}
          />
        ) : (
          <StoreList
            items={listed}
            stores={items}
            archived={show === "archived"}
            filterLabel={filterLabel}
            now={now}
            canDelete={canDelete}
            sender={sender}
            handlers={handlers}
            healthLines={healthLines}
            isSales={isSales}
            onBulkSend={setBulkItems}
          />
        )}
      </section>

      {bulkItems ? (
        <BulkSendDialog
          items={bulkItems}
          sender={sender}
          handlers={handlers}
          onClose={() => setBulkItems(null)}
        />
      ) : null}
    </>
  );
}
