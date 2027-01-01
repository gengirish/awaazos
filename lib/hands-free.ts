/**
 * Hands-free mode (voice, phase 4): the To make list read aloud, one order at a time,
 * moved along by spoken words. Pure and client-safe.
 *
 * 1. A short fixed list of words, matched here on the device. What was heard goes to no
 *    route of ours and to no model, so leaving the mic on costs nothing and works in a
 *    locked store. A phrase counts only when it is the whole of what was heard: kitchen
 *    talk with "ready" somewhere in it does nothing.
 * 2. The one change a voice can save is "Mark ready", because "Undo" takes it back. It is
 *    asked first, and only a "yes" soon after, for the order still on screen, saves it.
 *    This is the one exception to "no spoken yes" (lib/voice-action.ts rule 1). Accepting,
 *    money, handing over, out for delivery and cancelling stay taps on the board.
 * 3. What is read has the order's number, items, time and note, never who it is for.
 * 4. Every word has a button (the tap fallback).
 */

import { availableOrderActions, type BoardOrder } from "@/lib/drops-board";
import { formatIstTime, formatRelativeIstDay } from "@/lib/drops-time";
import { matchActionPhrase, shortOrderNumber, type ReplyLang, type Say } from "@/lib/voice-action";
import { normalisePhrase } from "@/lib/voice-command";

// ─── Words ───────────────────────────────────────────────────────────────────

type Word = "next" | "back" | "repeat" | "ready" | "yes" | "no" | "undo" | "total" | "stop";

export type HandsFreeCommand =
  | { kind: Word }
  /** "Order 42": go to it. `ready`: "Order 42 is ready", which still asks first. */
  | { kind: "order"; number: number; ready: boolean };

const WORDS: Record<Word, readonly string[]> = {
  next: ["next", "next order", "next one", "agla", "agla order", "नेक्स्ट", "नेक्स्ट ऑर्डर", "अगला", "अगला ऑर्डर", "ನೆಕ್ಸ್ಟ್"],
  back: ["back", "go back", "previous", "previous order", "pichla", "pichla order", "बैक", "पिछला", "पिछला ऑर्डर", "ಬ್ಯಾಕ್"],
  repeat: [
    "repeat",
    "again",
    "say again",
    "say it again",
    "read again",
    "read it again",
    "phir se",
    "phir se bolo",
    "रिपीट",
    "फिर से",
    "फिर से बोलो",
    "दोबारा",
    "दोबारा बोलो",
    "ರಿಪೀಟ್",
  ],
  ready: [
    "ready",
    "its ready",
    "it is ready",
    "order ready",
    "this is ready",
    "mark ready",
    "packed",
    "ready hai",
    "ready ho gaya",
    "रेडी",
    "रेडी है",
    "रेडी हो गया",
    "तैयार",
    "तैयार है",
    "तैयार हो गया",
    "ರೆಡಿ",
  ],
  yes: ["yes", "yes ready", "haan", "haan ji", "ji haan", "हाँ", "हां", "हा", "हाँ जी", "हां जी", "जी हाँ", "जी हां", "यस", "ಯೆಸ್", "ಹೌದು"],
  no: ["no", "not yet", "nahi", "nahin", "abhi nahi", "नहीं", "नही", "अभी नहीं", "नो", "ನೋ", "ಇಲ್ಲ"],
  undo: ["undo", "undo that", "undo ready", "अनडू", "अंडू", "ಅನ್‌ಡು"],
  total: ["total", "totals", "what to make", "what is left", "whats left", "kitna banana hai", "टोटल", "कितना बनाना है", "ಟೋಟಲ್"],
  stop: ["stop", "stop listening", "band karo", "स्टॉप", "बंद करो", "ಸ್ಟಾಪ್"],
};

const BY_PHRASE = new Map<string, Word>(
  (Object.keys(WORDS) as Word[]).flatMap((k) => WORDS[k].map((w): [string, Word] => [normalisePhrase(w), k])),
);
const GO_TO_ORDER = new RegExp(
  "^(?:go to |open )?(?:order|ऑर्डर|ಆರ್ಡರ್)(?: (?:number|no|नंबर))? (\\d{1,5})$".normalize("NFC"),
  "u",
);
const POLITE = /^(?:(?:ok|okay|please|ओके) )+|(?: (?:please|प्लीज))+$/gu;

/** The word for a whole phrase we know, else null (ignored: someone was just talking). */
export function matchHandsFree(heard: string): HandsFreeCommand | null {
  const phrase = normalisePhrase(heard).replace(POLITE, "");
  const word = BY_PHRASE.get(phrase);
  if (word) return { kind: word };
  const goTo = GO_TO_ORDER.exec(phrase);
  if (goTo) return { kind: "order", number: Number(goTo[1]), ready: false };
  const action = matchActionPhrase(phrase);
  if (action?.kind === "order_step" && action.step === "mark_ready" && action.number !== null) {
    return { kind: "order", number: action.number, ready: true };
  }
  return null;
}

/**
 * The language to listen in. The browser's recogniser is used in English and Hindi only;
 * a Kannada store says the English words ("next", "ready", "yes") and is answered in Kannada.
 */
export function handsFreeListenLang(voiceLang: string): "en-IN" | "hi-IN" {
  return voiceLang === "hi-IN" ? "hi-IN" : "en-IN";
}

// ─── The list ────────────────────────────────────────────────────────────────

/** An order with the time it is wanted; `dueAt` null = as soon as it can be made. */
export type HandsFreeOrder = BoardOrder & { dueAt: string | null };

/** The To make orders, soonest first. One with no time is due from when it was placed. */
export function handsFreeQueue(
  orders: readonly BoardOrder[],
  drops: readonly { id: string; fulfilmentStartsAt: string }[],
): HandsFreeOrder[] {
  const dropStart = new Map(drops.map((d) => [d.id, d.fulfilmentStartsAt]));
  return orders
    .filter((o) => o.bucket === "preparing")
    .map((o) => ({ ...o, dueAt: o.fulfilAt ?? (o.dropId ? (dropStart.get(o.dropId) ?? null) : null) }))
    .sort(
      (a, b) =>
        Date.parse(a.dueAt ?? a.createdAt) - Date.parse(b.dueAt ?? b.createdAt) ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id),
    );
}

/** Everything still to make, biggest first. Same name = same line, as the board's own list. */
export function handsFreeTotals(orders: readonly Pick<BoardOrder, "items">[]): { name: string; qty: number }[] {
  const byName = new Map<string, number>();
  for (const o of orders) for (const i of o.items) byName.set(i.name, (byName.get(i.name) ?? 0) + i.qty);
  return [...byName]
    .map(([name, qty]) => ({ name, qty }))
    .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name));
}

export function orderLabel(o: Pick<BoardOrder, "billNumber">): string {
  return String(shortOrderNumber(o.billNumber) ?? o.billNumber);
}

// ─── What is said ────────────────────────────────────────────────────────────

const DAY: Record<"Today" | "Tomorrow", Say> = {
  Today: { "en-IN": "today", "hi-IN": "आज", "kn-IN": "ಇವತ್ತು" },
  Tomorrow: { "en-IN": "tomorrow", "hi-IN": "कल", "kn-IN": "ನಾಳೆ" },
};

/** "Delivery, tomorrow 5:00 pm"; only "Pickup" when the order has no time. */
export function handsFreeDue(o: HandsFreeOrder, lang: ReplyLang, now: Date): string {
  const how: Say =
    o.fulfilmentType === "DELIVERY"
      ? { "en-IN": "Delivery", "hi-IN": "डिलीवरी", "kn-IN": "ಡೆಲಿವರಿ" }
      : { "en-IN": "Pickup", "hi-IN": "पिकअप", "kn-IN": "ಪಿಕಪ್" };
  if (!o.dueAt) return how[lang];
  const at = new Date(o.dueAt);
  const day = formatRelativeIstDay(at, now);
  return `${how[lang]}, ${day === "Today" || day === "Tomorrow" ? DAY[day][lang] : day} ${formatIstTime(at)}`;
}

function itemList(items: readonly { name: string; qty: number }[]): string {
  return items.map((i) => `${i.qty} ${i.name}`).join(", ");
}

function readOrder(o: HandsFreeOrder, lang: ReplyLang, now: Date): string {
  const n = orderLabel(o);
  const head: Say = { "en-IN": `Order ${n}`, "hi-IN": `ऑर्डर ${n}`, "kn-IN": `ಆರ್ಡರ್ ${n}` };
  const note: Say = { "en-IN": "Note", "hi-IN": "नोट", "kn-IN": "ಸೂಚನೆ" };
  const text = o.notes?.trim();
  return [
    `${head[lang]}. ${itemList(o.items)}.`,
    `${handsFreeDue(o, lang, now)}.`,
    ...(text ? [`${note[lang]}: ${text}`] : []),
  ].join(" ");
}

const ALL_DONE: Say = {
  "en-IN": "Nothing left on this list.",
  "hi-IN": "इस लिस्ट में कुछ बाकी नहीं है।",
  "kn-IN": "ಈ ಪಟ್ಟಿಯಲ್ಲಿ ಏನೂ ಬಾಕಿ ಇಲ್ಲ.",
};

// ─── The session ─────────────────────────────────────────────────────────────

/** A "yes" later than this after the question is someone else's yes. Covers the question being read out. */
export const ASK_WINDOW_MS = 20_000;

export type HandsFreeState = {
  /** The order on screen; null only when the list is empty. */
  orderId: string | null;
  /** Its place, kept so that when it leaves the list the next one takes over. */
  index: number;
  /** "Mark order 42 ready?" is waiting for a yes, asked at this time (ms). */
  askedAt: number | null;
  /** The last order marked ready here: what "undo" takes back. */
  lastReady: { id: string; label: string } | null;
};

export const HANDS_FREE_START: HandsFreeState = { orderId: null, index: 0, askedAt: null, lastReady: null };

export type HandsFreeEvent =
  | { kind: "start" }
  | HandsFreeCommand
  /** The Mark ready button: a tap on the order itself, so it is not asked again. */
  | { kind: "tap_ready" }
  | { kind: "saved"; action: "mark_ready" | "unready"; id: string; label: string }
  | { kind: "not_saved" };

export type HandsFreeStep = {
  state: HandsFreeState;
  /** Shown and read out; null = nothing to say. */
  say: string | null;
  /** A change to make now, through the board's own action. */
  save?: { id: string; label: string; action: "mark_ready" | "unready" };
  stop?: true;
};

/** The order on screen: the one named, or whatever took its place in the list. */
export function currentOrder(
  state: Pick<HandsFreeState, "orderId" | "index">,
  orders: readonly HandsFreeOrder[],
): HandsFreeOrder | null {
  return orders.find((o) => o.id === state.orderId) ?? orders[Math.min(state.index, orders.length - 1)] ?? null;
}

export type HandsFreeContext = {
  /** `handsFreeQueue`, as it is now. */
  orders: readonly HandsFreeOrder[];
  isFrozen: (o: { dropId: string | null }) => boolean;
  lang: ReplyLang;
  now: Date;
};

export function canMarkReady(o: BoardOrder, frozen: boolean): boolean {
  return availableOrderActions(o, frozen).has("mark_ready");
}

export function handsFreeStep(state: HandsFreeState, event: HandsFreeEvent, ctx: HandsFreeContext): HandsFreeStep {
  const { orders, lang, now } = ctx;
  const on = currentOrder(state, orders);
  const onIndex = on ? orders.indexOf(on) : 0;
  const quiet = { ...state, askedAt: null };
  const ignore: HandsFreeStep = { state, say: null };

  const say = (s: Say, next: HandsFreeState = quiet): HandsFreeStep => ({ state: next, say: s[lang] });
  /** Put the order at `index` on screen and read it, after `lead`. */
  const show = (index: number, lead: Say | null = null, lastReady = state.lastReady): HandsFreeStep => {
    const o = orders[index];
    const text = o ? readOrder(o, lang, now) : ALL_DONE[lang];
    return {
      state: { orderId: o?.id ?? null, index, askedAt: null, lastReady },
      say: lead ? `${lead[lang]} ${text}` : text,
    };
  };
  const ask = (o: HandsFreeOrder): HandsFreeStep => {
    const at = { ...quiet, orderId: o.id, index: orders.indexOf(o) };
    const n = orderLabel(o);
    if (canMarkReady(o, ctx.isFrozen(o))) {
      return say(
        {
          "en-IN": `Mark order ${n} ready? Say yes or no.`,
          "hi-IN": `ऑर्डर ${n} तैयार है? हाँ या नहीं बोलें।`,
          "kn-IN": `ಆರ್ಡರ್ ${n} ರೆಡಿ ಆಗಿದೆಯಾ? Yes ಅಥವಾ no ಹೇಳಿ.`,
        },
        { ...at, askedAt: now.getTime() },
      );
    }
    return say(
      o.fulfilmentType === "DELIVERY"
        ? {
            "en-IN": `Order ${n} is a delivery. Mark it out for delivery on the Orders screen when it leaves.`,
            "hi-IN": `ऑर्डर ${n} डिलीवरी का है। निकलने पर ऑर्डर स्क्रीन पर बताएँ।`,
            "kn-IN": `ಆರ್ಡರ್ ${n} ಡೆಲಿವರಿ. ಹೊರಟಾಗ ಆರ್ಡರ್ಸ್ ಸ್ಕ್ರೀನ್‌ನಲ್ಲಿ ಗುರುತಿಸಿ.`,
          }
        : {
            "en-IN": `Order ${n} can't be marked ready now. Check it on the Orders screen.`,
            "hi-IN": `ऑर्डर ${n} अभी रेडी नहीं हो सकता। ऑर्डर स्क्रीन पर देखें।`,
            "kn-IN": `ಆರ್ಡರ್ ${n} ಈಗ ರೆಡಿ ಮಾಡಲು ಆಗುವುದಿಲ್ಲ. ಆರ್ಡರ್ಸ್ ಸ್ಕ್ರೀನ್ ನೋಡಿ.`,
          },
      at,
    );
  };
  const markReady = (o: HandsFreeOrder): HandsFreeStep => ({
    state: { ...quiet, orderId: o.id, index: orders.indexOf(o) },
    say: null,
    save: { id: o.id, label: orderLabel(o), action: "mark_ready" },
  });

  switch (event.kind) {
    case "start":
      return show(0);
    case "stop":
      return { state: quiet, say: null, stop: true };
    case "repeat":
      return show(onIndex);
    case "next":
    case "back": {
      if (!on) return show(0);
      // `on` already took the place of an order that left the list: that is the next one.
      const to = on.id === state.orderId ? onIndex + (event.kind === "next" ? 1 : -1) : onIndex;
      if (to >= orders.length) {
        return say({ "en-IN": "That was the last order.", "hi-IN": "यह आखिरी ऑर्डर था।", "kn-IN": "ಇದು ಕೊನೆಯ ಆರ್ಡರ್." });
      }
      if (to < 0) {
        return say({ "en-IN": "This is the first order.", "hi-IN": "यह पहला ऑर्डर है।", "kn-IN": "ಇದು ಮೊದಲ ಆರ್ಡರ್." });
      }
      return show(to);
    }
    case "total": {
      if (orders.length === 0) return say(ALL_DONE);
      const all = itemList(handsFreeTotals(orders));
      const n = orders.length;
      return say({
        "en-IN": `${n} ${n === 1 ? "order" : "orders"} left: ${all}.`,
        "hi-IN": `${n} ऑर्डर बाकी: ${all}.`,
        "kn-IN": `${n} ಆರ್ಡರ್ ಬಾಕಿ: ${all}.`,
      });
    }
    case "order": {
      const found = orders.filter((o) => shortOrderNumber(o.billNumber) === event.number);
      const first = found[0];
      if (!first) {
        return say({
          "en-IN": `Order ${event.number} isn't on this list.`,
          "hi-IN": `ऑर्डर ${event.number} इस लिस्ट में नहीं है।`,
          "kn-IN": `ಆರ್ಡರ್ ${event.number} ಈ ಪಟ್ಟಿಯಲ್ಲಿ ಇಲ್ಲ.`,
        });
      }
      // Numbers start again every day, so two can share one: read the first, never ask about a guess.
      return event.ready && found.length === 1 ? ask(first) : show(orders.indexOf(first));
    }
    case "ready":
      // The order that was on screen left the list (another phone): read the new one, don't ask about it.
      return on && on.id === state.orderId ? ask(on) : show(onIndex);
    case "tap_ready":
      return on && canMarkReady(on, ctx.isFrozen(on)) ? markReady(on) : ignore;
    case "yes": {
      if (state.askedAt === null) return ignore;
      if (now.getTime() - state.askedAt > ASK_WINDOW_MS) return { state: quiet, say: null };
      return on && on.id === state.orderId && canMarkReady(on, ctx.isFrozen(on)) ? markReady(on) : show(onIndex);
    }
    case "no":
      if (state.askedAt === null) return ignore;
      return say({ "en-IN": "OK, not marked.", "hi-IN": "ठीक है, नहीं किया।", "kn-IN": "ಸರಿ, ಗುರುತಿಸಿಲ್ಲ." });
    case "undo":
      if (!state.lastReady) {
        return say({ "en-IN": "Nothing to undo.", "hi-IN": "वापस लेने को कुछ नहीं है।", "kn-IN": "ಹಿಂತೆಗೆಯಲು ಏನೂ ಇಲ್ಲ." });
      }
      return { state: quiet, say: null, save: { ...state.lastReady, action: "unready" } };
    case "saved": {
      if (event.action === "mark_ready") {
        return show(
          onIndex,
          {
            "en-IN": `Order ${event.label} is ready.`,
            "hi-IN": `ऑर्डर ${event.label} तैयार।`,
            "kn-IN": `ಆರ್ಡರ್ ${event.label} ರೆಡಿ.`,
          },
          { id: event.id, label: event.label },
        );
      }
      const back = orders.findIndex((o) => o.id === event.id);
      return show(
        back >= 0 ? back : onIndex,
        {
          "en-IN": `Order ${event.label} is back on the list.`,
          "hi-IN": `ऑर्डर ${event.label} लिस्ट में वापस आ गया।`,
          "kn-IN": `ಆರ್ಡರ್ ${event.label} ಪಟ್ಟಿಗೆ ಮರಳಿದೆ.`,
        },
        null,
      );
    }
    case "not_saved":
      return say({
        "en-IN": "That may not be saved. Check the Orders screen.",
        "hi-IN": "शायद सेव नहीं हुआ। ऑर्डर स्क्रीन पर देखें।",
        "kn-IN": "ಸೇವ್ ಆಗಿಲ್ಲದಿರಬಹುದು. ಆರ್ಡರ್ಸ್ ಸ್ಕ್ರೀನ್ ನೋಡಿ.",
      });
  }
}
