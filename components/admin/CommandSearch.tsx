"use client";

import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import {
  SEARCH_DEBOUNCE_MS,
  adminSearchResponseSchema,
  type AdminSearchResult,
} from "@/lib/admin-search";
import { formatINR } from "@/lib/currency";
import { formatIstDateTime } from "@/lib/datetime";
import { cn } from "@/lib/utils";

type Status = "idle" | "loading" | "done" | "error";
type Option = { id: string; href: string; kind: "store" | "order"; index: number };

/** Another field (not ours) that takes typing: Ctrl/Cmd+K must not steal focus from it. */
function isOtherTextField(target: EventTarget | null, own: HTMLElement | null): boolean {
  if (!(target instanceof HTMLElement) || target === own) return false;
  return target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA";
}

/**
 * Ctrl/Cmd+K search for the platform admin (SUPER_ADMIN only; the page decides). WAI-ARIA 1.2
 * combobox + listbox: focus stays in the input and `aria-activedescendant` names the active option.
 * Results come from GET /api/admin/search, checked with `adminSearchResponseSchema`.
 */
export function CommandSearch() {
  const router = useRouter();
  const uid = useId();
  const listId = `${uid}-list`;
  const labelId = `${uid}-label`;
  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<Status>("idle");
  const [result, setResult] = useState<AdminSearchResult | null>(null);
  const [active, setActive] = useState(-1);
  const [hint, setHint] = useState("Ctrl K");

  const options = useMemo<Option[]>(() => {
    if (!result) return [];
    const stores = result.stores.map((s, i) => ({ id: `${uid}-s${i}`, href: s.href, kind: "store" as const, index: i }));
    const orders = result.orders.map((o, i) => ({
      id: `${uid}-o${i}`,
      href: o.href,
      kind: "order" as const,
      index: i,
    }));
    return [...stores, ...orders];
  }, [result, uid]);

  useEffect(() => {
    if (/Mac|iPhone|iPad/.test(navigator.platform)) setHint("⌘K");
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !e.altKey && !e.shiftKey) {
        if (isOtherTextField(e.target, inputRef.current)) return;
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        setOpen(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    function onDown(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setStatus("idle");
      setResult(null);
      setActive(-1);
      return;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(async () => {
      setStatus("loading");
      try {
        const res = await fetch(`/api/admin/search?q=${encodeURIComponent(q)}`, { signal: ctrl.signal });
        if (!res.ok) throw new Error("not ok");
        const parsed = adminSearchResponseSchema.safeParse(await res.json());
        if (!parsed.success) throw new Error("bad shape");
        setResult(parsed.data.data);
        setActive(-1);
        setStatus("done");
      } catch (err) {
        if (ctrl.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
        setResult(null);
        setStatus("error");
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [query]);

  const go = useCallback(
    (href: string) => {
      setOpen(false);
      router.push(href);
    },
    [router],
  );

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    const n = options.length;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setOpen(true);
        if (n) setActive((a) => (a + 1) % n);
        break;
      case "ArrowUp":
        e.preventDefault();
        setOpen(true);
        if (n) setActive((a) => (a <= 0 ? n - 1 : a - 1));
        break;
      case "Home":
        if (open && n) {
          e.preventDefault();
          setActive(0);
        }
        break;
      case "End":
        if (open && n) {
          e.preventDefault();
          setActive(n - 1);
        }
        break;
      case "Enter":
        if (open && active >= 0 && options[active]) {
          e.preventDefault();
          go(options[active].href);
        }
        break;
      case "Escape":
        if (active >= 0) setActive(-1);
        else if (open) setOpen(false);
        else inputRef.current?.blur();
        break;
    }
  }

  const trimmed = query.trim();
  const showPopup = open && trimmed.length >= 2 && status !== "idle";
  const statusText =
    status === "loading"
      ? "Searching…"
      : status === "error"
        ? "Search isn't working right now."
        : status === "done"
          ? options.length === 0
            ? "No stores or orders match"
            : `${options.length} ${options.length === 1 ? "result" : "results"}`
          : "";
  const storeCount = result?.stores.length ?? 0;

  return (
    <div ref={rootRef} className="relative w-full sm:w-80">
      <label id={labelId} htmlFor={`${uid}-input`} className="sr-only">
        Search stores and orders
      </label>
      <div className="relative">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <input
          ref={inputRef}
          id={`${uid}-input`}
          type="text"
          role="combobox"
          aria-expanded={showPopup}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showPopup && active >= 0 ? options[active]?.id : undefined}
          autoComplete="off"
          spellCheck={false}
          maxLength={80}
          value={query}
          placeholder="Search stores, owners, orders…"
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          className="h-11 w-full rounded-lg border bg-card pl-9 pr-16 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <kbd
          aria-hidden="true"
          className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 rounded border bg-muted px-1.5 py-0.5 font-sans text-xs font-bold text-muted-foreground"
        >
          {hint}
        </kbd>
      </div>
      <p role="status" aria-live="polite" className="sr-only">
        {open ? statusText : ""}
      </p>
      {showPopup ? (
        <div className="absolute left-0 right-0 top-full z-50 mt-1 max-h-96 overflow-y-auto rounded-lg border bg-card p-1 shadow-lg">
          <div id={listId} role="listbox" aria-labelledby={labelId}>
            {result?.stores.length ? (
              <div role="group" aria-labelledby={`${uid}-g-stores`}>
                <p id={`${uid}-g-stores`} className="px-3 py-1 text-xs font-bold uppercase text-muted-foreground">
                  Stores
                </p>
                {result.stores.map((s, i) => {
                  const opt = options[i];
                  return (
                    <div
                      key={opt.id}
                      id={opt.id}
                      role="option"
                      aria-selected={active === i}
                      onMouseEnter={() => setActive(i)}
                      onClick={() => go(s.href)}
                      className={cn(
                        "flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm",
                        active === i && "bg-accent text-accent-foreground",
                      )}
                    >
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate font-bold">{s.name}</span>
                        <span className="truncate text-xs text-muted-foreground">{s.slug}</span>
                      </span>
                      {s.isDemo ? (
                        <span className="shrink-0 rounded border px-1.5 text-xs font-bold text-muted-foreground">Demo</span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
            {result?.orders.length ? (
              <div role="group" aria-labelledby={`${uid}-g-orders`}>
                <p id={`${uid}-g-orders`} className="px-3 py-1 text-xs font-bold uppercase text-muted-foreground">
                  Orders
                </p>
                {result.orders.map((o, i) => {
                  const opt = options[storeCount + i];
                  const idx = storeCount + i;
                  return (
                    <div
                      key={opt.id}
                      id={opt.id}
                      role="option"
                      aria-selected={active === idx}
                      onMouseEnter={() => setActive(idx)}
                      onClick={() => go(o.href)}
                      className={cn(
                        "flex min-h-11 cursor-pointer flex-col justify-center rounded-md px-3 py-2 text-sm",
                        active === idx && "bg-accent text-accent-foreground",
                      )}
                    >
                      <span className="flex items-center gap-2">
                        <span className="font-mono font-bold">{o.billNumber}</span>
                        <span className="min-w-0 truncate">{o.storeName}</span>
                      </span>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {formatINR(o.totalPaise)} · {formatIstDateTime(o.placedAt)} ·{" "}
                        {o.paymentStatus === "PAID" ? "Paid" : "Not paid"}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
          {status === "error" || (status === "done" && options.length === 0) || status === "loading" ? (
            <p aria-hidden="true" className="px-3 py-3 text-sm text-muted-foreground">
              {statusText}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
