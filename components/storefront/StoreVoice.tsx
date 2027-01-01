"use client";

import { Mic } from "lucide-react";
import { createContext, lazy, Suspense, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { isInAppBrowser } from "@/lib/install-prompt";
import type { StoreSize } from "@/lib/item-variants";

/**
 * "Order by voice" on the store page (rules in lib/buyer-voice.ts): one mic in the sticky
 * bar for every cart on the page. Each list that owns a cart (MenuOrder, DropOrder) registers
 * here, like it does with CartHub, and the sheet adds to whichever cart the item belongs to.
 *
 * The mic shows only where it can work: a list is taking orders, and the browser has speech
 * recognition. In-app browsers (Instagram, WhatsApp) don't, even when they claim to.
 */

// Loaded on the first tap, for the store page's bundle budget (as ShareStoreButton does).
const loadDialog = () => import("@/components/storefront/VoiceOrderDialog");
const VoiceOrderDialog = lazy(() => loadDialog().then((m) => ({ default: m.VoiceOrderDialog })));

export type VoiceListItem = {
  id: string;
  name: string;
  unit?: string | null;
  sizes?: StoreSize[];
  /** What the row shows for that size, sale included. */
  pricePaise: (size: StoreSize | null) => number;
  /** How many more this cart can take; 0 = sold out or at its limit. */
  left: (size: StoreSize | null) => number;
};
export type VoiceList = { label: string; items: VoiceListItem[] };
export type VoicePick = { itemId: string; sizeId: string | null; qty: number };
export type VoiceListEntry = { list: () => VoiceList; add: (picks: VoicePick[]) => void };

type VoiceApi = {
  register: (key: string, entry: VoiceListEntry) => () => void;
  /** Render order: pre-orders above the menu. */
  entries: () => [string, VoiceListEntry][];
};

const ApiContext = createContext<VoiceApi | null>(null);
/** Apart from the API, so a list joining doesn't re-render the other lists. */
const CountContext = createContext(0);

export function StoreVoiceProvider({ children }: { children: ReactNode }) {
  const map = useRef(new Map<string, VoiceListEntry>());
  const [count, setCount] = useState(0);
  const api = useMemo<VoiceApi>(
    () => ({
      register: (key, entry) => {
        map.current.set(key, entry);
        setCount(map.current.size);
        return () => {
          map.current.delete(key);
          setCount(map.current.size);
        };
      },
      entries: () => [...map.current],
    }),
    [],
  );
  return (
    <ApiContext.Provider value={api}>
      <CountContext.Provider value={count}>{children}</CountContext.Provider>
    </ApiContext.Provider>
  );
}

/** Offers a cart to the page's mic while `enabled`. `list` and `add` are read when used, never stored. */
export function useStoreVoiceList({ key, enabled, ...entry }: VoiceListEntry & { key: string; enabled: boolean }) {
  const api = useContext(ApiContext);
  const latest = useRef<VoiceListEntry>(entry);
  useEffect(() => {
    latest.current = entry;
  });
  useEffect(() => {
    if (!api || !enabled) return;
    return api.register(key, { list: () => latest.current.list(), add: (picks) => latest.current.add(picks) });
  }, [api, key, enabled]);
}

export function StoreVoiceButton({ theme }: { theme?: string }) {
  const api = useContext(ApiContext);
  const count = useContext(CountContext);
  const [supported, setSupported] = useState(false);
  // Set on the first tap, then kept, so the sheet closes with its animation.
  const [used, setUsed] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const has = "SpeechRecognition" in window || "webkitSpeechRecognition" in window;
    setSupported(has && !isInAppBrowser(navigator.userAgent, navigator.maxTouchPoints ?? 0));
  }, []);

  if (!api || !supported || count === 0) return null;
  return (
    <>
      <button
        type="button"
        aria-label="Order by voice"
        aria-haspopup="dialog"
        onPointerDown={() => void loadDialog().catch(() => undefined)}
        onClick={() => {
          setUsed(true);
          setOpen(true);
        }}
        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full border border-primary/40 bg-primary/10 text-primary transition-colors hover:bg-primary/15 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
      >
        <Mic className="h-4 w-4" aria-hidden="true" />
      </button>
      {used ? (
        <Suspense fallback={null}>
          <VoiceOrderDialog open={open} onOpenChange={setOpen} entries={api.entries} theme={theme} />
        </Suspense>
      ) : null}
    </>
  );
}
