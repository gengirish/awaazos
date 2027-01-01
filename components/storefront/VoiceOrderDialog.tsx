"use client";

import { Mic, Square, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { QtyStepper } from "@/components/storefront/StorefrontCheckout";
import type { VoiceListEntry, VoiceListItem } from "@/components/storefront/StoreVoice";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { RadioOption } from "@/components/ui/radio-option";
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog";
import { SizePicker } from "@/components/storefront/SizePicker";
import type { WebSpeechRecognition } from "@/hooks/useVoiceOrder";
import { BRAND_NAME } from "@/lib/brand";
import { BUYER_VOICE_LANGS, buyerVoiceLang, parseBuyerOrder, type BuyerVoiceLang } from "@/lib/buyer-voice";
import { formatINRCompact } from "@/lib/currency";
import { cn } from "@/lib/utils";
import { mapWebSpeechErrorCode } from "@/lib/voice-error";

const LANG_KEY = "awz_buyer_voice_lang";
/** Up to this many choices are a list; more are a drop-down (design-system.mdc). */
const CHOICES_MAX = 5;

const EXAMPLES: Record<BuyerVoiceLang, string> = {
  "en-IN": "“two … and one …”, with the names you see on this page",
  "hi-IN": "“दो … और एक …”, with the names you see on this page",
};

type Problem = "blocked" | "offline" | "silent" | "unsupported" | "failed";
const PROBLEM: Record<Problem, string> = {
  blocked: "The microphone is blocked. Allow it for this site in your browser, or add items by tapping.",
  offline: "Listening needs internet. Check your connection, or add items by tapping.",
  silent: "We didn't hear anything. Tap the mic and try again.",
  unsupported: "This browser can't listen in that language. Try the other one, or add items by tapping.",
  failed: "Listening stopped. Tap the mic and try again.",
};

/** One line of the order as it stands: what was heard, and what the buyer has settled. */
type Row = {
  id: number;
  heard: string;
  /** Registry refs ("menu/<itemId>") the words fit. */
  refs: string[];
  ref: string | null;
  sizeIds: Record<string, string>;
  qty: number;
  amount: string | null;
};
type Known = { entryKey: string; listLabel: string; item: VoiceListItem };

function problemOf(code: string): Problem | null {
  const reason = mapWebSpeechErrorCode(code);
  if (reason === "mic_denied") return "blocked";
  if (reason === "network_error") return "offline";
  if (reason === "lang_not_supported_stt") return "unsupported";
  if (reason === "no_speech_detected") return "silent";
  return reason === "voice_aborted" ? null : "failed";
}

/**
 * The "Order by voice" sheet (lib/buyer-voice.ts): say it, check it, add it to the cart.
 * Nothing is added without the tap, and the order itself is still placed at checkout.
 * Portalled outside the page's `data-theme`, so it carries its own.
 */
export function VoiceOrderDialog({
  open,
  onOpenChange,
  entries,
  theme,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: () => [string, VoiceListEntry][];
  theme?: string;
}) {
  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent data-theme={theme}>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Order by voice</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>Say what you want. You check it before it goes in your cart.</ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        {/* Unmounts with the sheet, which stops the mic and forgets what was said. */}
        <VoiceOrderPanel entries={entries} onDone={() => onOpenChange(false)} />
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

function VoiceOrderPanel({ entries, onDone }: { entries: () => [string, VoiceListEntry][]; onDone: () => void }) {
  const [lang, setLang] = useState<BuyerVoiceLang>(() => {
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(LANG_KEY);
    } catch {
      // Storage blocked: the phone's language decides.
    }
    return buyerVoiceLang(saved, navigator.language);
  });
  const [listening, setListening] = useState(false);
  const [live, setLive] = useState("");
  const [heard, setHeard] = useState("");
  const [problem, setProblem] = useState<Problem | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [unknown, setUnknown] = useState<string[]>([]);
  const recRef = useRef<WebSpeechRecognition | null>(null);
  const nextId = useRef(1);

  // The page's lists as they are now: a refresh behind the sheet shows on the next render.
  const lists = entries();
  const known = new Map<string, Known>();
  for (const [entryKey, entry] of lists) {
    const { label, items } = entry.list();
    for (const item of items) known.set(`${entryKey}/${item.id}`, { entryKey, listLabel: label, item });
  }
  const severalLists = lists.length > 1;
  const knownRef = useRef(known);
  useEffect(() => {
    knownRef.current = known;
  });

  const understand = useCallback((text: string) => {
    setHeard(text);
    const items = [...knownRef.current].map(([ref, { item }]) => ({ ref, name: item.name, unit: item.unit, sizes: item.sizes }));
    const result = parseBuyerOrder(text, items);
    const added = result.lines.map((l): Row => ({ ...l, id: nextId.current++, ref: l.refs.length === 1 ? l.refs[0]! : null }));
    setRows((r) => [...r, ...added]);
    setSkipped(result.skipped);
    setUnknown(result.unknown);
  }, []);

  const stop = useCallback(() => {
    const rec = recRef.current;
    recRef.current = null;
    setListening(false);
    setLive("");
    try {
      rec?.abort();
    } catch {
      // Already over.
    }
  }, []);

  function listen() {
    const Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Ctor) return setProblem("unsupported");
    stop();
    setProblem(null);
    setHeard("");
    setSkipped([]);
    setUnknown([]);
    const rec = new Ctor();
    let text = "";
    let failure: Problem | null = null;
    rec.lang = lang;
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onresult = (ev) => {
      if (recRef.current !== rec) return;
      text = Array.from(ev.results, (r) => r[0]?.transcript.trim() ?? "").filter(Boolean).join(" ");
      setLive(text);
    };
    rec.onerror = (ev) => {
      if (recRef.current === rec) failure = problemOf(ev.error);
    };
    rec.onend = () => {
      if (recRef.current !== rec) return;
      recRef.current = null;
      setListening(false);
      setLive("");
      if (text) understand(text);
      else setProblem(failure ?? "silent");
    };
    recRef.current = rec;
    setListening(true);
    try {
      rec.start();
    } catch {
      stop();
      setProblem("failed");
    }
  }

  // Closing the sheet, another app or a locked phone: stop hearing the room.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") stop();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      const rec = recRef.current;
      recRef.current = null;
      try {
        rec?.abort();
      } catch {
        // Already over.
      }
    };
  }, [stop]);

  function pickLang(next: BuyerVoiceLang) {
    stop();
    setLang(next);
    try {
      window.localStorage.setItem(LANG_KEY, next);
    } catch {
      // Storage blocked: the choice lasts for this visit.
    }
  }

  const change = (id: number, patch: Partial<Row>) => setRows((all) => all.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const remove = (id: number) => setRows((all) => all.filter((r) => r.id !== id));

  const views = rows.flatMap((row) => {
    const refs = row.refs.filter((r) => known.has(r));
    // The item left the page while the sheet was open.
    if (refs.length === 0) return [];
    const chosen = row.ref ? known.get(row.ref) : undefined;
    const sizes = chosen?.item.sizes;
    const size = (row.ref && sizes?.find((s) => s.id === row.sizeIds[row.ref!])) || null;
    const settled = !!chosen && (!sizes || !!size);
    const left = settled ? chosen.item.left(size) : 0;
    return [{ row, refs, chosen, sizes, size, settled, left, qty: settled ? Math.min(row.qty, left) : row.qty }];
  });
  const addable = views.filter((v) => v.settled && v.qty > 0);
  const count = addable.reduce((n, v) => n + v.qty, 0);
  const undecided = views.filter((v) => !v.settled).length;

  function addAll() {
    const byList = new Map<string, { itemId: string; sizeId: string | null; qty: number }[]>();
    for (const v of addable) {
      const pick = { itemId: v.chosen!.item.id, sizeId: v.size?.id ?? null, qty: v.qty };
      byList.set(v.chosen!.entryKey, [...(byList.get(v.chosen!.entryKey) ?? []), pick]);
    }
    for (const [key, entry] of lists) {
      const picks = byList.get(key);
      if (picks) entry.add(picks);
    }
    if (undecided === 0) return onDone();
    // Closing now would lose the ones that still need a choice.
    const added = new Set(addable.map((v) => v.row.id));
    setRows((all) => all.filter((r) => !added.has(r.id)));
  }

  const nameOf = (k: Known) => (severalLists ? `${k.item.name} (${k.listLabel})` : k.item.name);

  return (
    <>
      <ResponsiveDialogBody className="space-y-4">
        <fieldset>
          <legend className="sr-only">Language you will speak</legend>
          <div className="grid grid-cols-2 gap-2">
            {BUYER_VOICE_LANGS.map((l) => (
              <RadioOption
                key={l.code}
                name="buyer-voice-lang"
                value={l.code}
                size="compact"
                checked={lang === l.code}
                onChange={() => pickLang(l.code)}
                label={<span lang={l.code}>{l.label}</span>}
              />
            ))}
          </div>
        </fieldset>

        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={listening ? () => recRef.current?.stop() : listen}
            aria-label={listening ? "Stop listening" : rows.length > 0 ? "Say more" : "Start speaking"}
            className={cn(
              "inline-flex h-16 w-16 shrink-0 items-center justify-center rounded-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
              listening
                ? "bg-destructive text-destructive-foreground motion-safe:animate-pulse"
                : "bg-primary text-primary-foreground hover:bg-primary/90",
            )}
          >
            {listening ? <Square className="h-6 w-6" aria-hidden="true" /> : <Mic className="h-7 w-7" aria-hidden="true" />}
          </button>
          <div className="min-w-0 flex-1 text-sm" aria-live="polite">
            <p className="font-semibold">
              {listening ? "Listening…" : rows.length > 0 ? "Tap the mic to say more" : "Tap the mic and speak"}
            </p>
            <p className="break-words text-muted-foreground">
              {listening && live ? `“${live}”` : heard && !listening ? `Heard “${heard}”` : EXAMPLES[lang]}
            </p>
          </div>
        </div>

        {problem ? (
          <Notice tone="warning" role="alert">
            {PROBLEM[problem]}
          </Notice>
        ) : null}
        {heard && !listening && views.length === 0 && skipped.length === 0 ? (
          <Notice tone="warning" role="alert">
            We couldn&apos;t match that to anything this store is taking orders for. Try the name as it is written on the page.
          </Notice>
        ) : null}

        {views.length > 0 ? (
          <ul aria-label="What we heard" className="divide-y divide-border/60 rounded-xl border border-border/60">
            {views.map(({ row, refs, chosen, sizes, size, settled, left, qty }) => {
              const title = chosen ? nameOf(chosen) : `“${row.heard}”`;
              return (
                <li key={row.id} className="space-y-2 p-3">
                  <div className="flex items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm font-semibold">{title}</p>
                      {settled && left > 0 ? (
                        <p className="text-sm text-muted-foreground">
                          {formatINRCompact(chosen!.item.pricePaise(size))}
                          {chosen!.item.unit ? ` / ${chosen!.item.unit}` : ""}
                        </p>
                      ) : null}
                    </div>
                    {settled && qty > 0 ? (
                      <QtyStepper
                        itemName={chosen!.item.name}
                        qty={qty}
                        max={left}
                        onChange={(n) => (n < 1 ? remove(row.id) : change(row.id, { qty: n }))}
                      />
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Leave out ${chosen?.item.name ?? row.heard}`}
                        onClick={() => remove(row.id)}
                      >
                        <X aria-hidden="true" />
                      </Button>
                    )}
                  </div>

                  {settled && left === 0 ? <p className="text-sm font-medium">No more of this can be added.</p> : null}
                  {settled && left > 0 && row.qty > left ? (
                    <p className="text-sm font-medium">{`Only ${left} more can be added.`}</p>
                  ) : null}
                  {row.amount ? (
                    <p className="text-sm font-medium">{`You said ${row.amount}. Check how this item is sold before you add it.`}</p>
                  ) : null}

                  {refs.length > 1 ? (
                    refs.length <= CHOICES_MAX ? (
                      <fieldset className="space-y-1.5">
                        <legend className="mb-1.5 text-sm text-muted-foreground">Which one?</legend>
                        {refs.map((r) => (
                          <RadioOption
                            key={r}
                            name={`voice-choice-${row.id}`}
                            value={r}
                            checked={row.ref === r}
                            onChange={() => change(row.id, { ref: r })}
                            label={nameOf(known.get(r)!)}
                          />
                        ))}
                      </fieldset>
                    ) : (
                      <label className="flex flex-col gap-1 text-sm text-muted-foreground">
                        Which one?
                        <select
                          value={row.ref ?? ""}
                          onChange={(e) => change(row.id, { ref: e.target.value })}
                          className="min-h-11 w-full rounded-xl border border-input bg-background px-3 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <option value="" disabled>
                            Choose
                          </option>
                          {refs.map((r) => (
                            <option key={r} value={r}>
                              {nameOf(known.get(r)!)}
                            </option>
                          ))}
                        </select>
                      </label>
                    )
                  ) : null}

                  {chosen && sizes ? (
                    <div>
                      {size ? null : <p className="text-sm text-muted-foreground">Choose a size or colour</p>}
                      <SizePicker
                        itemId={`voice-${row.id}`}
                        itemName={chosen.item.name}
                        sizes={sizes}
                        pickedId={size?.id ?? null}
                        onPick={(id) => change(row.id, { sizeIds: { ...row.sizeIds, [row.ref!]: id } })}
                        inCart={[]}
                        priceNote={null}
                      />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}

        {skipped.length > 0 ? <p className="text-sm">Left out: {skipped.join(", ")}</p> : null}
        {unknown.length > 0 && views.length > 0 ? (
          <p className="text-sm">
            Not understood: {unknown.map((u) => `“${u}”`).join(", ")}. You can add a note to the store at checkout.
          </p>
        ) : null}

        <p className="text-xs text-muted-foreground">
          Your browser turns your speech into text, using its own speech service. {BRAND_NAME} and the store don&apos;t get the
          recording or the words.
        </p>
      </ResponsiveDialogBody>
      {views.length > 0 ? (
        <ResponsiveDialogFooter className="flex-col gap-2 sm:flex-col">
          {undecided > 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {undecided === 1 ? "1 item still needs a choice." : `${undecided} items still need a choice.`}
            </p>
          ) : null}
          <Button type="button" className="min-h-12 w-full" disabled={count === 0 || listening} onClick={addAll}>
            {count === 0 ? "Add to cart" : `Add ${count} ${count === 1 ? "item" : "items"} to cart`}
          </Button>
        </ResponsiveDialogFooter>
      ) : null}
    </>
  );
}
