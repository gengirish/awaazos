/**
 * Voice commands, phase 2: changing an order or an item by voice. Pure and client-safe.
 *
 * 1. Voice only PROPOSES. /api/ai/command finds the order or item and answers with a
 *    `VoiceProposal`; nothing is written until the seller taps its button. That tap calls
 *    the route the screen's own button calls (`voiceActionRequest`), which checks the role,
 *    the store and the order's state again. There is no spoken "yes" here
 *    (hands-free mode has one, for Mark ready only: lib/hands-free.ts rule 2).
 * 2. Only steps forward: accept, ready, out for delivery, handed over, paid. Cancel, refund,
 *    "Not received" and every undo stay on the Orders screen.
 * 3. One order or one item at a time. When several fit, the seller picks from a list.
 * 4. A proposal shows what the tap does beyond the words said: cash it records, stock
 *    counting it starts, a pre-order that goes on selling the item.
 */

import { formatINRCompact } from "@/lib/currency";
import {
  availableOrderActions,
  balanceDuePaise,
  firstName,
  orderActionBase,
  type BoardOrder,
  type OrderAction,
} from "@/lib/drops-board";
import { MAX_STOCK_QTY } from "@/lib/inventory";
import { levenshtein } from "@/lib/parse-order-align";
import type { VoiceEntryAction } from "@/lib/voice-entry";

/** Languages the answers are written in. Any other voice language is answered in English. */
export type ReplyLang = "en-IN" | "hi-IN" | "kn-IN";
export type Say = Record<ReplyLang, string>;

// ─── Commands ────────────────────────────────────────────────────────────────

export const VOICE_ORDER_STEPS = [
  "confirm",
  "mark_ready",
  "dispatch",
  "deliver",
  "mark_paid",
] as const satisfies readonly OrderAction[];
export type VoiceOrderStep = (typeof VOICE_ORDER_STEPS)[number];

export type VoiceItemChange =
  | { type: "sold_out" }
  | { type: "on_sale" }
  | { type: "set"; qty: number }
  | { type: "add"; qty: number }
  | { type: "remove"; qty: number };

export type VoiceActionCommand =
  /** `number` is the end of the bill number ("42" for AWZ-20270101-0042); null = not said. */
  | { kind: "order_step"; step: VoiceOrderStep; number: number | null }
  /** `names`: the item as heard, in each script we have it in. */
  | { kind: "item_change"; change: VoiceItemChange; names: readonly string[] };

// ─── What the seller confirms ────────────────────────────────────────────────

export type VoiceAction =
  | { type: "order"; orderId: string; dropId: string | null; step: VoiceOrderStep }
  | { type: "availability"; itemId: string; isAvailable: boolean }
  | { type: "stock"; itemId: string; change: { set: number } | { adjust: number } }
  /** Phase 3: expenses, purchases, prices and offers (lib/voice-entry.ts). */
  | VoiceEntryAction;

export type VoiceProposal = {
  /** The question: "Mark order 42 ready?" */
  title: string;
  /** Which one it is, and anything the tap does beyond the question. */
  details: string[];
  /** Button text. Buttons follow the app's language, English. */
  label: string;
  /** Said and shown once it is saved. */
  done: string;
  action: VoiceAction;
};

export type VoiceActionAnswer = {
  text: string;
  /** Where to do it by hand. */
  screen: "orders" | "menu" | "expenses" | "offers";
  /** None: `text` says why. One: confirm it. Several: pick one, then confirm it. */
  proposals: VoiceProposal[];
};

/** The request a confirmed proposal makes: the same one the screen's own button makes. */
export function voiceActionRequest(a: VoiceAction): { url: string; method: "PATCH" | "POST"; body: unknown } {
  switch (a.type) {
    case "order":
      return {
        url: `${orderActionBase(a.dropId)}/${encodeURIComponent(a.orderId)}`,
        method: "PATCH",
        body: { action: a.step },
      };
    case "availability":
      return {
        url: `/api/menu/${encodeURIComponent(a.itemId)}`,
        method: "PATCH",
        body: { isAvailable: a.isAvailable },
      };
    case "stock":
      return { url: `/api/menu/${encodeURIComponent(a.itemId)}/stock`, method: "POST", body: a.change };
    case "expense":
      return { url: "/api/expenses", method: "POST", body: a.body };
    case "purchase":
      return {
        url: `/api/menu/${encodeURIComponent(a.itemId)}/purchases`,
        method: "POST",
        body: { lines: [{ qty: a.qty }], ...(a.costInRupees === null ? {} : { costInRupees: a.costInRupees }) },
      };
    case "price":
      return {
        url: `/api/menu/${encodeURIComponent(a.itemId)}`,
        method: "PATCH",
        body: { priceInRupees: a.priceInRupees },
      };
    case "offer_start":
      return { url: "/api/offers", method: "POST", body: a.body };
    case "offer_switch":
      return { url: `/api/offers/${encodeURIComponent(a.offerId)}`, method: "PATCH", body: { isActive: a.isActive } };
  }
}

// ─── Known phrases ───────────────────────────────────────────────────────────

const STEP_WORDS: Record<VoiceOrderStep, readonly string[]> = {
  confirm: ["accepted", "accept", "एक्सेप्ट", "ಅಕ್ಸೆಪ್ಟ್"],
  mark_ready: ["ready", "packed", "रेडी", "तैयार", "ರೆಡಿ"],
  dispatch: ["out for delivery"],
  deliver: ["delivered", "picked up", "handed over", "डिलीवर्ड", "ಡೆಲಿವರ್ಡ್"],
  mark_paid: ["paid", "पेड", "ಪೇಡ್"],
};
const STEP_BY_WORD = new Map(
  VOICE_ORDER_STEPS.flatMap((s) => STEP_WORDS[s].map((w): [string, VoiceOrderStep] => [w.normalize("NFC"), s])),
);

const DONE_TAIL =
  "(?: (?:hai|है|karo|kar do|करो|कर दो|mark karo|mark kar do|ho gaya|हो गया|madi|ಮಾಡಿ|aytu|ಆಯ್ತು|ide|ಇದೆ))?";
const ORDER_STEP = new RegExp(
  `^(?:mark )?(?:order|ऑर्डर|ಆರ್ಡರ್)(?: (?:number|no|नंबर|ನಂಬರ್))? (\\d{1,5})(?: (?:as|is|ko|को))? (${[...STEP_BY_WORD.keys()].join("|")})${DONE_TAIL}$`.normalize("NFC"),
  "u",
);
const ACCEPT_ORDER = /^accept order(?: (?:number|no))? (\d{1,5})$/u;
const SOLD_OUT = new RegExp(
  `^(?:mark )?(.+?)(?: (?:is|are|as|ko|को))? (?:sold out|khatam|खत्म|ಖಾಲಿ)${DONE_TAIL}$`.normalize("NFC"),
  "u",
);
const LEFT = /^(.+?) (\d{1,6}) left$/u;
/** Words that make it a question, a "not", or more than one item: not for a pattern to decide. */
const NOT_AN_ITEM =
  /(?:^| )(?:not|no|isnt|arent|dont|is|are|what|whats|which|how|if|when|kya|kaun|nahi|nahin|नहीं|क्या|all|everything|anything|sab|order|orders|and|aur)(?: |$)/u;

/**
 * An order step or an item change said in a shape we know. `phrase` is already
 * normalised (`normalisePhrase`). An item here is only a guess: the route uses it
 * when it is exactly an item's name, and asks Claude otherwise.
 */
export function matchActionPhrase(phrase: string): VoiceActionCommand | null {
  const order = ORDER_STEP.exec(phrase);
  const step = order && STEP_BY_WORD.get(order[2]!);
  if (order && step) return { kind: "order_step", step, number: Number(order[1]) };
  const accept = ACCEPT_ORDER.exec(phrase);
  if (accept) return { kind: "order_step", step: "confirm", number: Number(accept[1]) };

  const sold = SOLD_OUT.exec(phrase);
  if (sold) return NOT_AN_ITEM.test(sold[1]!) ? null : { kind: "item_change", change: { type: "sold_out" }, names: [sold[1]!] };
  const left = LEFT.exec(phrase);
  const qty = Number(left?.[2]);
  if (!left || NOT_AN_ITEM.test(left[1]!) || qty > MAX_STOCK_QTY) return null;
  return { kind: "item_change", change: { type: "set", qty }, names: [left[1]!] };
}

// ─── Orders ──────────────────────────────────────────────────────────────────

/** Orders or items offered when it isn't clear which one was meant. */
export const MAX_CHOICES = 6;

/** "AWZ-20270101-0042" → 42. Numbers start again every day, so two orders can share one. */
export function shortOrderNumber(billNumber: string): number | null {
  const tail = /(\d+)$/.exec(billNumber)?.[1];
  return tail ? Number(tail) : null;
}

const STEP_LABEL: Record<VoiceOrderStep, string> = {
  confirm: "Yes, accept",
  mark_ready: "Yes, mark ready",
  dispatch: "Yes, out for delivery",
  deliver: "Yes, handed over",
  mark_paid: "Yes, mark paid",
};

function stepTitle(step: VoiceOrderStep, n: string, amount: string, delivery: boolean): Say {
  switch (step) {
    case "confirm":
      return {
        "en-IN": `Accept order ${n}?`,
        "hi-IN": `ऑर्डर ${n} एक्सेप्ट करें?`,
        "kn-IN": `ಆರ್ಡರ್ ${n} ಒಪ್ಪಿಕೊಳ್ಳಬೇಕಾ?`,
      };
    case "mark_ready":
      return {
        "en-IN": `Mark order ${n} ready?`,
        "hi-IN": `ऑर्डर ${n} तैयार है?`,
        "kn-IN": `ಆರ್ಡರ್ ${n} ರೆಡಿ ಆಗಿದೆಯಾ?`,
      };
    case "dispatch":
      return {
        "en-IN": `Mark order ${n} out for delivery?`,
        "hi-IN": `ऑर्डर ${n} डिलीवरी के लिए निकल गया?`,
        "kn-IN": `ಆರ್ಡರ್ ${n} ಡೆಲಿವರಿಗೆ ಹೊರಟಿದೆಯಾ?`,
      };
    case "deliver":
      return {
        "en-IN": `Mark order ${n} ${delivery ? "delivered" : "picked up"}?`,
        "hi-IN": `ऑर्डर ${n} ग्राहक को मिल गया?`,
        "kn-IN": `ಆರ್ಡರ್ ${n} ಗ್ರಾಹಕರಿಗೆ ಸಿಕ್ಕಿದೆಯಾ?`,
      };
    case "mark_paid":
      return {
        "en-IN": `Mark order ${n} paid, ${amount}?`,
        "hi-IN": `ऑर्डर ${n} के ${amount} मिल गए?`,
        "kn-IN": `ಆರ್ಡರ್ ${n} ರ ${amount} ಬಂದಿದೆಯಾ?`,
      };
  }
}

function orderProposal(o: BoardOrder, step: VoiceOrderStep, lang: ReplyLang): VoiceProposal {
  const n = String(shortOrderNumber(o.billNumber) ?? o.billNumber);
  const owed = o.paymentStatus === "PAID" ? 0 : balanceDuePaise(o) || o.totalPaise;
  const amount = formatINRCompact(owed);
  const details = [
    `${o.billNumber} · ${firstName(o.customerName) || "Customer"} · ${formatINRCompact(o.totalPaise)}`,
  ];
  if (step === "deliver" && owed > 0) {
    const say: Say =
      o.paymentMethod === "CASH"
        ? {
            "en-IN": `This also records ${amount} cash as received.`,
            "hi-IN": `इससे ${amount} कैश मिला हुआ भी दर्ज होगा।`,
            "kn-IN": `ಇದರಿಂದ ${amount} ನಗದು ಬಂದಿದೆ ಎಂದೂ ದಾಖಲಾಗುತ್ತದೆ.`,
          }
        : {
            "en-IN": `${amount} is still to be paid.`,
            "hi-IN": `${amount} लेना अभी बाकी है।`,
            "kn-IN": `${amount} ಇನ್ನೂ ಬರಬೇಕು.`,
          };
    details.push(say[lang]);
  }
  if (step === "mark_paid") {
    const say: Say = {
      "en-IN": "Only after the money has reached you.",
      "hi-IN": "पैसा मिलने के बाद ही दबाएँ।",
      "kn-IN": "ಹಣ ಬಂದ ಮೇಲೆ ಮಾತ್ರ ಒತ್ತಿ.",
    };
    details.push(say[lang]);
  }
  const done: Say = {
    "en-IN": `Done. Order ${n} is updated.`,
    "hi-IN": `हो गया। ऑर्डर ${n} अपडेट हो गया।`,
    "kn-IN": `ಆಯ್ತು. ಆರ್ಡರ್ ${n} ಅಪ್‌ಡೇಟ್ ಆಗಿದೆ.`,
  };
  return {
    title: stepTitle(step, n, amount, o.fulfilmentType === "DELIVERY")[lang],
    details,
    label: STEP_LABEL[step],
    done: done[lang],
    action: { type: "order", orderId: o.id, dropId: o.dropId, step },
  };
}

/**
 * `orders` is the board's list, `isFrozen` the board's rule for a locked pre-order.
 * What applies is `availableOrderActions`, the same function the card's buttons use.
 */
export function proposeOrderStep(
  command: Extract<VoiceActionCommand, { kind: "order_step" }>,
  orders: readonly BoardOrder[],
  isFrozen: (dropId: string | null) => boolean,
  lang: ReplyLang,
): VoiceActionAnswer {
  const { step, number } = command;
  const answer = (say: Say, proposals: VoiceProposal[] = []): VoiceActionAnswer => ({
    text: say[lang],
    screen: "orders",
    proposals,
  });
  const named = number === null ? orders : orders.filter((o) => shortOrderNumber(o.billNumber) === number);
  const fits = named
    .filter((o) => availableOrderActions(o, isFrozen(o.dropId)).has(step))
    // The one waiting longest first.
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  if (fits.length === 0 && number === null) {
    return answer({
      "en-IN": "No order is waiting for that.",
      "hi-IN": "इसके लिए कोई ऑर्डर बाकी नहीं है।",
      "kn-IN": "ಅದಕ್ಕೆ ಯಾವ ಆರ್ಡರ್ ಬಾಕಿ ಇಲ್ಲ.",
    });
  }
  if (named.length === 0) {
    return answer({
      "en-IN": `I can't find order ${number}.`,
      "hi-IN": `ऑर्डर ${number} नहीं मिला।`,
      "kn-IN": `ಆರ್ಡರ್ ${number} ಸಿಗಲಿಲ್ಲ.`,
    });
  }
  if (fits.length === 0) {
    return answer({
      "en-IN": `Order ${number} can't be changed that way now. Check it on the screen.`,
      "hi-IN": `ऑर्डर ${number} में अभी यह बदलाव नहीं हो सकता। स्क्रीन पर देखें।`,
      "kn-IN": `ಆರ್ಡರ್ ${number} ಅನ್ನು ಈಗ ಹಾಗೆ ಬದಲಾಯಿಸಲು ಆಗುವುದಿಲ್ಲ. ಸ್ಕ್ರೀನ್‌ನಲ್ಲಿ ನೋಡಿ.`,
    });
  }
  const proposals = fits.slice(0, MAX_CHOICES).map((o) => orderProposal(o, step, lang));
  if (proposals.length === 1) return { text: proposals[0]!.title, screen: "orders", proposals };
  return answer(
    { "en-IN": "Which order? Tap one.", "hi-IN": "कौन सा ऑर्डर? एक चुनें।", "kn-IN": "ಯಾವ ಆರ್ಡರ್? ಒಂದನ್ನು ಆರಿಸಿ." },
    proposals,
  );
}

// ─── Items ───────────────────────────────────────────────────────────────────

export type NamedItem = { id: string; name: string; aliases: string[] };

const similarity = (a: string, b: string) =>
  a === b ? 1 : 1 - levenshtein(a, b) / Math.max(a.length, b.length, 1);
/** A whole name this alike, or every word said this alike to a word of the name, is a candidate. */
const WHOLE_MIN = 0.7;
const WORD_MIN = 0.8;
/** The best candidate is taken alone only when it beats the next by this much. */
const CLEAR_WIN = 0.1;

/**
 * Items a spoken name could mean, best first. An exact name is that item alone;
 * an exact alias is every item that has it ("chai"). Otherwise the whole name sounds
 * alike, or each word said is in the name ("paneer" → Paneer Tikka, Paneer Roll).
 * `normalise` is `normalisePhrase`: it keeps Indian scripts.
 */
export function matchSpokenItem<T extends NamedItem>(
  names: readonly string[],
  items: readonly T[],
  normalise: (s: string) => string,
): { items: T[]; exact: boolean } {
  const said = [...new Set(names.map(normalise).filter(Boolean))];
  const byName = items.filter((i) => said.includes(normalise(i.name)));
  if (byName.length > 0) return { items: byName, exact: true };
  const byAlias = items.filter((i) => i.aliases.some((a) => said.includes(normalise(a))));
  if (byAlias.length > 0) return { items: byAlias, exact: true };

  const score = (item: T): number => {
    let best = 0;
    for (const label of [item.name, ...item.aliases].map(normalise).filter(Boolean)) {
      const words = label.split(" ");
      for (const s of said) {
        const whole = similarity(s, label);
        if (whole >= WHOLE_MIN) best = Math.max(best, whole);
        const eachWordIsThere = s.split(" ").every((w) => words.some((l) => similarity(w, l) >= WORD_MIN));
        if (eachWordIsThere) best = Math.max(best, WHOLE_MIN);
      }
    }
    return best;
  };
  const scored = items
    .map((item) => ({ item, s: score(item) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s);
  if (scored.length > 1 && scored[0]!.s - scored[1]!.s >= CLEAR_WIN) return { items: [scored[0]!.item], exact: false };
  return { items: scored.map((x) => x.item), exact: false };
}

/** An item as `proposeItemChange` needs it. */
export type VoiceItem = {
  id: string;
  name: string;
  isAvailable: boolean;
  hasSizes: boolean;
  /** Units left (lib/inventory.ts); null = stock not counted. */
  stockLeft: number | null;
  /** A pre-order that is open or opens later sells it, whatever "sold out" says. */
  inOpenDrop: boolean;
};

/** A proposal, or the sentence that says why there is none. */
type ItemResult = { proposal: VoiceProposal } | { why: Say };

function availabilityProposal(item: VoiceItem, on: boolean, lang: ReplyLang): ItemResult {
  const { name, stockLeft } = item;
  if (item.isAvailable === on) {
    return {
      why: on
        ? {
            "en-IN": `${name} is already on sale.`,
            "hi-IN": `${name} पहले से बिक रहा है।`,
            "kn-IN": `${name} ಈಗಾಗಲೇ ಮಾರಾಟದಲ್ಲಿದೆ.`,
          }
        : {
            "en-IN": `${name} is already sold out.`,
            "hi-IN": `${name} पहले से सोल्ड आउट है।`,
            "kn-IN": `${name} ಈಗಾಗಲೇ ಸೋಲ್ಡ್ ಔಟ್ ಆಗಿದೆ.`,
          },
    };
  }
  const details: string[] = [];
  if (!on && item.inOpenDrop) {
    const say: Say = {
      "en-IN": "Your pre-order still sells it. Change that on the pre-order.",
      "hi-IN": "आपके प्री-ऑर्डर में यह बिकता रहेगा। उसे प्री-ऑर्डर में बदलें।",
      "kn-IN": "ನಿಮ್ಮ ಪ್ರೀ-ಆರ್ಡರ್‌ನಲ್ಲಿ ಇದು ಮಾರಾಟವಾಗುತ್ತಲೇ ಇರುತ್ತದೆ. ಅದನ್ನು ಅಲ್ಲಿ ಬದಲಾಯಿಸಿ.",
    };
    details.push(say[lang]);
  }
  if (on && stockLeft !== null && stockLeft <= 0) {
    const say: Say = {
      "en-IN": "No stock is left, so buyers still see Sold out until you add stock.",
      "hi-IN": "स्टॉक बचा नहीं है, इसलिए स्टॉक जोड़ने तक ग्राहक को सोल्ड आउट दिखेगा।",
      "kn-IN": "ಸ್ಟಾಕ್ ಉಳಿದಿಲ್ಲ, ಸ್ಟಾಕ್ ಸೇರಿಸುವವರೆಗೆ ಗ್ರಾಹಕರಿಗೆ ಸೋಲ್ಡ್ ಔಟ್ ಎಂದೇ ಕಾಣುತ್ತದೆ.",
    };
    details.push(say[lang]);
  }
  const title: Say = on
    ? {
        "en-IN": `Put ${name} back on sale?`,
        "hi-IN": `${name} फिर से बेचना शुरू करें?`,
        "kn-IN": `${name} ಮತ್ತೆ ಮಾರಾಟಕ್ಕೆ ಇಡಬೇಕಾ?`,
      }
    : {
        "en-IN": `Mark ${name} sold out?`,
        "hi-IN": `${name} सोल्ड आउट करें?`,
        "kn-IN": `${name} ಸೋಲ್ಡ್ ಔಟ್ ಮಾಡಬೇಕಾ?`,
      };
  const done: Say = on
    ? {
        "en-IN": `Done. ${name} is back on sale.`,
        "hi-IN": `हो गया। ${name} फिर से बिक रहा है।`,
        "kn-IN": `ಆಯ್ತು. ${name} ಮತ್ತೆ ಮಾರಾಟದಲ್ಲಿದೆ.`,
      }
    : {
        "en-IN": `Done. ${name} is marked sold out.`,
        "hi-IN": `हो गया। ${name} सोल्ड आउट है।`,
        "kn-IN": `ಆಯ್ತು. ${name} ಸೋಲ್ಡ್ ಔಟ್ ಆಗಿದೆ.`,
      };
  return {
    proposal: {
      title: title[lang],
      details,
      label: on ? "Yes, back on sale" : "Yes, sold out",
      done: done[lang],
      action: { type: "availability", itemId: item.id, isAvailable: on },
    },
  };
}

function stockProposal(
  item: VoiceItem,
  change: Extract<VoiceItemChange, { qty: number }>,
  lang: ReplyLang,
): ItemResult {
  const { name, stockLeft } = item;
  const { type, qty } = change;
  if (item.hasSizes) {
    return {
      why: {
        "en-IN": `${name} has sizes or colours. Change their stock on the screen.`,
        "hi-IN": `${name} के साइज़ या रंग हैं। उनका स्टॉक स्क्रीन पर बदलें।`,
        "kn-IN": `${name} ಗೆ ಸೈಜ್ ಅಥವಾ ಬಣ್ಣಗಳಿವೆ. ಅವುಗಳ ಸ್ಟಾಕ್ ಸ್ಕ್ರೀನ್‌ನಲ್ಲಿ ಬದಲಾಯಿಸಿ.`,
      },
    };
  }
  if (type !== "set" && stockLeft === null) {
    return {
      why: {
        "en-IN": `Stock isn't counted for ${name} yet. Say how many are left to start.`,
        "hi-IN": `${name} का स्टॉक अभी गिना नहीं जा रहा। शुरू करने के लिए बताएँ कितने बचे हैं।`,
        "kn-IN": `${name} ಸ್ಟಾಕ್ ಇನ್ನೂ ಎಣಿಸುತ್ತಿಲ್ಲ. ಶುರು ಮಾಡಲು ಎಷ್ಟು ಉಳಿದಿದೆ ಎಂದು ಹೇಳಿ.`,
      },
    };
  }
  const details: string[] = [];
  if (stockLeft === null) {
    const say: Say = {
      "en-IN": "This starts counting stock: buyers see Sold out when it runs out.",
      "hi-IN": "इससे स्टॉक गिनना शुरू होगा: खत्म होने पर ग्राहक को सोल्ड आउट दिखेगा।",
      "kn-IN": "ಇದರಿಂದ ಸ್ಟಾಕ್ ಎಣಿಕೆ ಶುರುವಾಗುತ್ತದೆ: ಮುಗಿದಾಗ ಗ್ರಾಹಕರಿಗೆ ಸೋಲ್ಡ್ ಔಟ್ ಕಾಣುತ್ತದೆ.",
    };
    details.push(say[lang]);
  } else {
    const after = type === "set" ? qty : Math.max(0, stockLeft + (type === "add" ? qty : -qty));
    const say: Say = {
      "en-IN": `${stockLeft} left now, ${after} after this.`,
      "hi-IN": `अभी ${stockLeft} बचे हैं, इसके बाद ${after}।`,
      "kn-IN": `ಈಗ ${stockLeft} ಉಳಿದಿದೆ, ಇದರ ನಂತರ ${after}.`,
    };
    details.push(say[lang]);
  }
  if (!item.isAvailable && type !== "remove") {
    const say: Say = {
      "en-IN": "It stays marked sold out until you put it back on sale.",
      "hi-IN": "जब तक आप फिर से बेचना शुरू न करें, यह सोल्ड आउट रहेगा।",
      "kn-IN": "ಮತ್ತೆ ಮಾರಾಟಕ್ಕೆ ಇಡುವವರೆಗೆ ಇದು ಸೋಲ್ಡ್ ಔಟ್ ಆಗಿಯೇ ಇರುತ್ತದೆ.",
    };
    details.push(say[lang]);
  }
  const titles: Record<typeof type, Say> = {
    set: {
      "en-IN": `Set ${name} stock to ${qty}?`,
      "hi-IN": `${name} का स्टॉक ${qty} करें?`,
      "kn-IN": `${name} ಸ್ಟಾಕ್ ${qty} ಮಾಡಬೇಕಾ?`,
    },
    add: {
      "en-IN": `Add ${qty} to ${name} stock?`,
      "hi-IN": `${name} के स्टॉक में ${qty} जोड़ें?`,
      "kn-IN": `${name} ಸ್ಟಾಕ್‌ಗೆ ${qty} ಸೇರಿಸಬೇಕಾ?`,
    },
    remove: {
      "en-IN": `Take ${qty} off ${name} stock?`,
      "hi-IN": `${name} के स्टॉक से ${qty} घटाएँ?`,
      "kn-IN": `${name} ಸ್ಟಾಕ್‌ನಿಂದ ${qty} ಕಡಿಮೆ ಮಾಡಬೇಕಾ?`,
    },
  };
  const done: Say = {
    "en-IN": `Done. ${name} stock is saved.`,
    "hi-IN": `हो गया। ${name} का स्टॉक सेव हो गया।`,
    "kn-IN": `ಆಯ್ತು. ${name} ಸ್ಟಾಕ್ ಸೇವ್ ಆಗಿದೆ.`,
  };
  return {
    proposal: {
      title: titles[type][lang],
      details,
      label: "Yes, save stock",
      done: done[lang],
      action: {
        type: "stock",
        itemId: item.id,
        change: type === "set" ? { set: qty } : { adjust: type === "add" ? qty : -qty },
      },
    },
  };
}

/** `items`: what the spoken name matched (`matchSpokenItem`), best first. */
export function proposeItemChange(
  change: VoiceItemChange,
  items: readonly VoiceItem[],
  lang: ReplyLang,
): VoiceActionAnswer {
  const answer = (say: Say, proposals: VoiceProposal[] = []): VoiceActionAnswer => ({
    text: say[lang],
    screen: "menu",
    proposals,
  });
  const results = items
    .slice(0, MAX_CHOICES)
    .map((i) =>
      "qty" in change ? stockProposal(i, change, lang) : availabilityProposal(i, change.type === "on_sale", lang),
    );
  const first = results[0];
  if (!first) {
    return answer({
      "en-IN": "I can't find that item. Say its name as it is on your list.",
      "hi-IN": "वह आइटम नहीं मिला। नाम वैसे ही बोलें जैसे लिस्ट में है।",
      "kn-IN": "ಆ ಐಟಂ ಸಿಗಲಿಲ್ಲ. ಪಟ್ಟಿಯಲ್ಲಿರುವ ಹೆಸರನ್ನೇ ಹೇಳಿ.",
    });
  }
  const proposals = results.flatMap((r) => ("proposal" in r ? [r.proposal] : []));
  if (proposals.length === 0) return answer("why" in first ? first.why : { "en-IN": "", "hi-IN": "", "kn-IN": "" });
  // One item was meant: confirm it. Of several, the one that can change isn't always the one they said.
  if (items.length === 1) return { text: proposals[0]!.title, screen: "menu", proposals };
  return answer(
    { "en-IN": "Which one? Tap it.", "hi-IN": "कौन सा? एक चुनें।", "kn-IN": "ಯಾವುದು? ಒಂದನ್ನು ಆರಿಸಿ." },
    proposals,
  );
}
