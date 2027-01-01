/**
 * Voice commands, phase 3: everyday entry. An expense, stock that was bought, a new
 * price, a simple sale or switching an offer. Pure and client-safe; the reads are
 * lib/voice-entry-server.ts. The rules of lib/voice-action.ts hold here too (voice only
 * proposes, the seller's tap saves through the screen's own route), and:
 *
 * 1. MANAGER and OWNER only, like cost price and the Menu screen, checked before
 *    anything is read: a cashier must not hear a cost or a price change.
 * 2. "Bought" follows how the store counts cost of goods (lib/expense.ts rule 4).
 *    ITEM_COST: stock received on a product, with its cost. SPEND (kitchens): money
 *    spent on ingredients. When a SPEND store names an item it sells, both are
 *    offered and the seller picks.
 * 3. A price is always the new price, never "5 more" or "5 less" (`isRelativePrice`).
 *    The card shows the price now and after, and points out a very large change.
 * 4. A spoken offer is a percentage off everything or off one item. Anything with a
 *    minimum, a free item or other dates is made on the Offers screen.
 * 5. Amounts are integer paise here; rupees only in the request body.
 */

import { formatINRCompact, paiseToRupees } from "@/lib/currency";
import {
  categoriesForEntry,
  expenseCategoryLabel,
  MAX_EXPENSE_NOTE,
  MAX_EXPENSE_PAISE,
  type CostMethod,
  type ExpenseCategory,
} from "@/lib/expense";
import { MAX_STOCK_QTY } from "@/lib/inventory";
import { MAX_COST_PAISE } from "@/lib/item-cost";
import { OFFER_NAME_MAX } from "@/lib/offers";
import type { StoreKind } from "@/lib/store-vocabulary";
import { MAX_CHOICES, type ReplyLang, type Say, type VoiceActionAnswer, type VoiceProposal } from "@/lib/voice-action";

// ─── Commands ────────────────────────────────────────────────────────────────

export type SpentDay = "today" | "yesterday";
/** When a spoken sale stops: tonight, tomorrow night, or when the seller turns it off. */
export type OfferUntil = "today" | "tomorrow" | null;

export type VoiceEntryCommand =
  | {
      kind: "expense";
      amountPaise: number;
      category: ExpenseCategory;
      note: string | null;
      day: SpentDay;
      monthly: boolean;
    }
  | {
      kind: "bought";
      names: readonly string[];
      qty: number | null;
      amountPaise: number;
      /** The amount is for one piece, or for all of them. */
      per: "each" | "all";
      note: string | null;
      day: SpentDay;
    }
  | { kind: "price_change"; names: readonly string[]; pricePaise: number }
  /** `names` null: everything. */
  | { kind: "offer_start"; percent: number; names: readonly string[] | null; until: OfferUntil }
  /** `names` empty: they said only "the offer". */
  | { kind: "offer_switch"; on: boolean; names: readonly string[] };

/** ₹1,00,000, the ceiling a spoken price has everywhere (lib/zod-menu.ts). */
export const MAX_SPOKEN_PRICE_PAISE = 10_000_000;
export const MIN_OFFER_PERCENT = 1;
export const MAX_OFFER_PERCENT = 90;

// ─── What the tap saves ──────────────────────────────────────────────────────

export type VoiceEntryAction =
  | {
      type: "expense";
      body: {
        amountInRupees: number;
        category: ExpenseCategory;
        spentOn: string;
        note: string | null;
        repeatsMonthly: boolean;
      };
    }
  | { type: "purchase"; itemId: string; qty: number; costInRupees: number | null }
  | { type: "price"; itemId: string; priceInRupees: number }
  | {
      type: "offer_start";
      body: { name: string; eligibility: "ALL" | "ITEMS"; eligibleItemIds: string[]; minQty: 1; percentBps: number; endsOn: string | null };
    }
  | { type: "offer_switch"; offerId: string; isActive: boolean };

// ─── Known phrases ───────────────────────────────────────────────────────────

/** Words that are a category by themselves. Anything else goes to Claude. */
const CATEGORY_WORDS: Record<string, ExpenseCategory> = {
  gas: "gas_power",
  electricity: "gas_power",
  packaging: "packaging",
  packing: "packaging",
  delivery: "delivery",
  ads: "ads",
  rent: "rent",
  wages: "staff",
  salary: "staff",
};
const RUPEES = "(?: (?:rs|rupees|rupaye))?";
const SPENT = new RegExp(`^(?:i |we )?(?:spent|paid) (?:rs )?(\\d{1,7})${RUPEES} (?:on|for) ([a-z]+)( yesterday)?(?: today)?$`, "u");
const PRICE = new RegExp(`^(?:change |set |make )?(.+?) (?:price|rate) (?:to |is now |is |now )?(?:rs )?(\\d{1,6})${RUPEES}$`, "u");
const BOUGHT = new RegExp(`^(?:i |we )?(?:bought|received) (\\d{1,6}) (.+?) (?:at|for) (?:rs )?(\\d{1,6})${RUPEES} each$`, "u");
const PERCENT_OFF = /^(?:start |give |put )?(\d{1,2}) (?:percent|per cent) off (?:on |for )?(.+?)( today)?$/u;
const SWITCH = /^(stop|turn off|switch off|start|turn on|switch on) (?:the |my )?(.+?) offer$/u;
const EVERYTHING = new Set(["everything", "all items", "all products", "the whole menu", "whole menu", "the whole store"]);
/** Makes it a question, a "not", or more than one thing: not for a pattern to decide. */
const NOT_A_NAME =
  /(?:^| )(?:not|no|dont|what|whats|which|how|if|when|is|are|and|aur|all|every|everything|by|from|order|orders|percent|off|above|over|kya|nahi)(?: |$)/u;

/**
 * An entry said in a shape we know. `phrase` is normalised (`normalisePhrase`), with "%"
 * already written as "percent". A name here is a guess: the route uses it only when it is
 * exactly an item's or offer's name, and asks Claude otherwise.
 */
export function matchEntryPhrase(phrase: string): VoiceEntryCommand | null {
  const spent = SPENT.exec(phrase);
  if (spent) {
    const category = Object.hasOwn(CATEGORY_WORDS, spent[2]!) ? CATEGORY_WORDS[spent[2]!] : undefined;
    const amountPaise = Number(spent[1]) * 100;
    if (!category || amountPaise <= 0 || amountPaise > MAX_EXPENSE_PAISE) return null;
    return { kind: "expense", amountPaise, category, note: null, day: spent[3] ? "yesterday" : "today", monthly: false };
  }
  const bought = BOUGHT.exec(phrase);
  if (bought) {
    const qty = Number(bought[1]);
    const amountPaise = Number(bought[3]) * 100;
    if (NOT_A_NAME.test(bought[2]!) || qty < 1 || qty > MAX_STOCK_QTY || amountPaise <= 0) return null;
    return { kind: "bought", names: [bought[2]!], qty, amountPaise, per: "each", note: `${qty} ${bought[2]}`, day: "today" };
  }
  const price = PRICE.exec(phrase);
  if (price) {
    const pricePaise = Number(price[2]) * 100;
    if (NOT_A_NAME.test(price[1]!) || pricePaise <= 0 || pricePaise > MAX_SPOKEN_PRICE_PAISE) return null;
    return { kind: "price_change", names: [price[1]!], pricePaise };
  }
  const off = PERCENT_OFF.exec(phrase);
  if (off) {
    const percent = Number(off[1]);
    if (percent < MIN_OFFER_PERCENT || percent > MAX_OFFER_PERCENT) return null;
    const until: OfferUntil = off[3] ? "today" : null;
    if (EVERYTHING.has(off[2]!)) return { kind: "offer_start", percent, names: null, until };
    return NOT_A_NAME.test(off[2]!) ? null : { kind: "offer_start", percent, names: [off[2]!], until };
  }
  const flip = SWITCH.exec(phrase);
  if (flip && !/(?:^| )(?:and|not|no|all|every)(?: |$)/u.test(flip[2]!)) {
    return { kind: "offer_switch", on: !/stop|off/u.test(flip[1]!), names: [flip[2]!] };
  }
  return null;
}

/**
 * "5 rupaye badha do", "reduce by 10": the number is a difference, not the new price.
 * Needs the number in digits; the prompt covers the rest, and the card shows both prices.
 */
export function isRelativePrice(transcript: string): boolean {
  const said = transcript.normalize("NFC").toLowerCase();
  return (
    /(?:^|\s)by\s+(?:rs\.?\s*|₹\s*)?\d/u.test(said) ||
    /\d\s*(?:rs|rupees?|rupaye|rupaya|rupayi|रुपये|रुपए|ರೂಪಾಯಿ)?\s*(?:more|less|extra|badha|ghata|kam|zyada|jyada|jasti|hecchu|kammi|kadime|बढ़ा|बढ़ा|घटा|कम|ज़्यादा|ज्यादा|ಜಾಸ್ತಿ|ಹೆಚ್ಚು|ಕಮ್ಮಿ|ಕಡಿಮೆ)/u.test(said)
  );
}

// ─── Shared ──────────────────────────────────────────────────────────────────

/** "2027-01-02" → "02/01/2027". */
function dayLabel(key: string): string {
  return key.split("-").reverse().join("/");
}

type Result = { proposal: VoiceProposal } | { why: Say };

const WHICH: Say = { "en-IN": "Which one? Tap it.", "hi-IN": "कौन सा? एक चुनें।", "kn-IN": "ಯಾವುದು? ಒಂದನ್ನು ಆರಿಸಿ." };
const NO_ITEM: Say = {
  "en-IN": "I can't find that item. Say its name as it is on your list.",
  "hi-IN": "वह आइटम नहीं मिला। नाम वैसे ही बोलें जैसे लिस्ट में है।",
  "kn-IN": "ಆ ಐಟಂ ಸಿಗಲಿಲ್ಲ. ಪಟ್ಟಿಯಲ್ಲಿರುವ ಹೆಸರನ್ನೇ ಹೇಳಿ.",
};
const TOO_HIGH: Say = {
  "en-IN": "That amount looks too high. Please enter it on the screen.",
  "hi-IN": "यह रकम बहुत ज़्यादा लग रही है। स्क्रीन पर डालें।",
  "kn-IN": "ಈ ಮೊತ್ತ ತುಂಬಾ ಹೆಚ್ಚು ಅನಿಸುತ್ತಿದೆ. ಸ್ಕ್ರೀನ್‌ನಲ್ಲಿ ಹಾಕಿ.",
};

/** `found`: how many things the spoken name matched. One: confirm it. Several: pick first. */
function answerFor(
  screen: VoiceActionAnswer["screen"],
  results: readonly Result[],
  found: number,
  none: Say,
  lang: ReplyLang,
): VoiceActionAnswer {
  const proposals = results.flatMap((r) => ("proposal" in r ? [r.proposal] : []));
  const why = results.find((r): r is { why: Say } => "why" in r)?.why ?? none;
  if (proposals.length === 0) return { text: why[lang], screen, proposals };
  return { text: found === 1 && proposals.length === 1 ? proposals[0]!.title : WHICH[lang], screen, proposals };
}

/** Rule 1. */
export function managersOnly(screen: VoiceActionAnswer["screen"], lang: ReplyLang): VoiceActionAnswer {
  const say: Say = {
    "en-IN": "Only the store's owner or manager can do that.",
    "hi-IN": "यह सिर्फ़ मालिक या मैनेजर कर सकते हैं।",
    "kn-IN": "ಇದನ್ನು ಮಾಲೀಕರು ಅಥವಾ ಮ್ಯಾನೇಜರ್ ಮಾತ್ರ ಮಾಡಬಹುದು.",
  };
  return { text: say[lang], screen, proposals: [] };
}

/** Where each entry is done by hand. */
export function entryScreen(command: VoiceEntryCommand): VoiceActionAnswer["screen"] {
  switch (command.kind) {
    case "expense":
      return "expenses";
    case "bought":
    case "price_change":
      return "menu";
    case "offer_start":
    case "offer_switch":
      return "offers";
  }
}

// ─── Expense ─────────────────────────────────────────────────────────────────

export type EntryContext = {
  lang: ReplyLang;
  store: StoreKind;
  method: CostMethod;
  /** IST day keys. */
  today: string;
  yesterday: string;
  tomorrow: string;
};

function expenseResult(
  e: { amountPaise: number; category: ExpenseCategory; note: string | null; day: SpentDay; monthly: boolean },
  ctx: EntryContext,
): Result {
  const { lang } = ctx;
  if (e.amountPaise <= 0 || e.amountPaise > MAX_EXPENSE_PAISE) return { why: TOO_HIGH };
  if (!categoriesForEntry(ctx.method).includes(e.category)) {
    return {
      why: {
        "en-IN": "Your stock cost comes from each product's cost price, so it isn't added as an expense. Say what you bought, how many and the price.",
        "hi-IN": "आपके स्टॉक का खर्च हर प्रोडक्ट की लागत से गिना जाता है, इसलिए यहाँ नहीं जुड़ता। बताएँ क्या खरीदा, कितने और किस दाम पर।",
        "kn-IN": "ನಿಮ್ಮ ಸ್ಟಾಕ್ ವೆಚ್ಚ ಪ್ರತಿ ಪ್ರಾಡಕ್ಟ್‌ನ ಕಾಸ್ಟ್ ಬೆಲೆಯಿಂದ ಬರುತ್ತದೆ, ಇಲ್ಲಿ ಸೇರುವುದಿಲ್ಲ. ಏನು, ಎಷ್ಟು, ಯಾವ ಬೆಲೆಗೆ ಕೊಂಡಿರಿ ಹೇಳಿ.",
      },
    };
  }
  const amount = formatINRCompact(e.amountPaise);
  const label = expenseCategoryLabel(e.category, ctx.store);
  const spentOn = e.day === "yesterday" ? ctx.yesterday : ctx.today;
  const note = e.note?.trim().slice(0, MAX_EXPENSE_NOTE) || null;
  const details = [`${label} · ${dayLabel(spentOn)}${note ? ` · ${note}` : ""}`];
  if (e.monthly) {
    const say: Say = {
      "en-IN": "Counts every month until you stop it.",
      "hi-IN": "बंद करने तक हर महीने गिना जाएगा।",
      "kn-IN": "ನಿಲ್ಲಿಸುವವರೆಗೆ ಪ್ರತಿ ತಿಂಗಳೂ ಲೆಕ್ಕಕ್ಕೆ ಬರುತ್ತದೆ.",
    };
    details.push(say[lang]);
  }
  const title: Say = {
    "en-IN": `Add an expense of ${amount}?`,
    "hi-IN": `${amount} का खर्च जोड़ें?`,
    "kn-IN": `${amount} ಖರ್ಚು ಸೇರಿಸಬೇಕಾ?`,
  };
  const done: Say = {
    "en-IN": `Done. ${amount} expense is saved.`,
    "hi-IN": `हो गया। ${amount} का खर्च सेव हो गया।`,
    "kn-IN": `ಆಯ್ತು. ${amount} ಖರ್ಚು ಸೇವ್ ಆಗಿದೆ.`,
  };
  return {
    proposal: {
      title: title[lang],
      details,
      label: "Yes, add expense",
      done: done[lang],
      action: {
        type: "expense",
        body: {
          amountInRupees: paiseToRupees(e.amountPaise),
          category: e.category,
          spentOn,
          note,
          repeatsMonthly: e.monthly,
        },
      },
    },
  };
}

export function proposeExpense(
  command: Extract<VoiceEntryCommand, { kind: "expense" }>,
  ctx: EntryContext,
): VoiceActionAnswer {
  return answerFor("expenses", [expenseResult(command, ctx)], 1, TOO_HIGH, ctx.lang);
}

// ─── Bought ──────────────────────────────────────────────────────────────────

/** An item as these entries need it. Read only for a MANAGER or OWNER (rule 1). */
export type EntryItem = {
  id: string;
  name: string;
  pricePaise: number;
  hasSizes: boolean;
  /** Some size has its own price, so the item's price isn't the whole story. */
  sizesHavePrices: boolean;
  /** Units left; null = stock not counted. */
  stockLeft: number | null;
  /** A pre-order that is open or opens later sells it at its own price. */
  inOpenDrop: boolean;
};

type Bought = Extract<VoiceEntryCommand, { kind: "bought" }>;

function purchaseResult(item: EntryItem, c: Bought, ctx: EntryContext): Result {
  const { lang } = ctx;
  const { name, stockLeft } = item;
  if (c.qty === null) {
    return {
      why: {
        "en-IN": `How many ${name} did you buy? Say the number too.`,
        "hi-IN": `${name} कितने खरीदे? संख्या भी बोलें।`,
        "kn-IN": `${name} ಎಷ್ಟು ಕೊಂಡಿರಿ? ಸಂಖ್ಯೆಯನ್ನೂ ಹೇಳಿ.`,
      },
    };
  }
  if (item.hasSizes) {
    return {
      why: {
        "en-IN": `${name} has sizes or colours. Use Received stock on the screen.`,
        "hi-IN": `${name} के साइज़ या रंग हैं। स्क्रीन पर Received stock से जोड़ें।`,
        "kn-IN": `${name} ಗೆ ಸೈಜ್ ಅಥವಾ ಬಣ್ಣಗಳಿವೆ. ಸ್ಕ್ರೀನ್‌ನಲ್ಲಿ Received stock ಬಳಸಿ.`,
      },
    };
  }
  if (stockLeft === null) {
    return {
      why: {
        "en-IN": `Stock isn't counted for ${name} yet. Say how many are left to start.`,
        "hi-IN": `${name} का स्टॉक अभी गिना नहीं जा रहा। शुरू करने के लिए बताएँ कितने बचे हैं।`,
        "kn-IN": `${name} ಸ್ಟಾಕ್ ಇನ್ನೂ ಎಣಿಸುತ್ತಿಲ್ಲ. ಶುರು ಮಾಡಲು ಎಷ್ಟು ಉಳಿದಿದೆ ಎಂದು ಹೇಳಿ.`,
      },
    };
  }
  const splits = c.per === "each" || c.amountPaise % c.qty === 0;
  const unit = c.per === "each" ? c.amountPaise : splits ? c.amountPaise / c.qty : null;
  if (unit !== null && unit > MAX_COST_PAISE) return { why: TOO_HIGH };

  const after = stockLeft + c.qty;
  const stock: Say = {
    "en-IN": `${stockLeft} left now, ${after} after this.`,
    "hi-IN": `अभी ${stockLeft} बचे हैं, इसके बाद ${after}।`,
    "kn-IN": `ಈಗ ${stockLeft} ಉಳಿದಿದೆ, ಇದರ ನಂತರ ${after}.`,
  };
  const details = [stock[lang]];
  if (unit !== null) {
    const each = formatINRCompact(unit);
    const total = formatINRCompact(unit * c.qty);
    const say: Say = {
      "en-IN": `${each} each, ${total} in all. ${each} becomes its cost price.`,
      "hi-IN": `एक का ${each}, कुल ${total}। ${each} इसकी लागत बन जाएगी।`,
      "kn-IN": `ಒಂದಕ್ಕೆ ${each}, ಒಟ್ಟು ${total}. ${each} ಇದರ ಕಾಸ್ಟ್ ಬೆಲೆ ಆಗುತ್ತದೆ.`,
    };
    details.push(say[lang]);
  } else {
    const total = formatINRCompact(c.amountPaise);
    const say: Say = {
      "en-IN": `${total} doesn't divide evenly by ${c.qty}, so the cost isn't saved. Add it on the screen.`,
      "hi-IN": `${total} को ${c.qty} में बराबर नहीं बाँट सकते, इसलिए लागत सेव नहीं होगी। उसे स्क्रीन पर डालें।`,
      "kn-IN": `${total} ಅನ್ನು ${c.qty} ಕ್ಕೆ ಸಮವಾಗಿ ಹಂಚಲಾಗದು, ಕಾಸ್ಟ್ ಸೇವ್ ಆಗುವುದಿಲ್ಲ. ಅದನ್ನು ಸ್ಕ್ರೀನ್‌ನಲ್ಲಿ ಹಾಕಿ.`,
    };
    details.push(say[lang]);
  }
  if (c.day === "yesterday") {
    const say: Say = {
      "en-IN": "It is recorded with today's date.",
      "hi-IN": "यह आज की तारीख से दर्ज होगा।",
      "kn-IN": "ಇದು ಇವತ್ತಿನ ದಿನಾಂಕದಲ್ಲಿ ದಾಖಲಾಗುತ್ತದೆ.",
    };
    details.push(say[lang]);
  }
  if (ctx.method === "SPEND") {
    const say: Say = {
      "en-IN": "This is not added to your expenses.",
      "hi-IN": "यह आपके खर्च में नहीं जुड़ेगा।",
      "kn-IN": "ಇದು ನಿಮ್ಮ ಖರ್ಚಿಗೆ ಸೇರುವುದಿಲ್ಲ.",
    };
    details.push(say[lang]);
  }
  const title: Say = {
    "en-IN": `Add ${c.qty} ${name} to stock as bought?`,
    "hi-IN": `खरीदे हुए ${c.qty} ${name} स्टॉक में जोड़ें?`,
    "kn-IN": `ಕೊಂಡ ${c.qty} ${name} ಸ್ಟಾಕ್‌ಗೆ ಸೇರಿಸಬೇಕಾ?`,
  };
  const done: Say = {
    "en-IN": `Done. ${c.qty} ${name} added to stock.`,
    "hi-IN": `हो गया। ${c.qty} ${name} स्टॉक में जुड़ गए।`,
    "kn-IN": `ಆಯ್ತು. ${c.qty} ${name} ಸ್ಟಾಕ್‌ಗೆ ಸೇರಿದೆ.`,
  };
  return {
    proposal: {
      title: title[lang],
      details,
      label: "Yes, add to stock",
      done: done[lang],
      action: { type: "purchase", itemId: item.id, qty: c.qty, costInRupees: unit === null ? null : paiseToRupees(unit) },
    },
  };
}

/** Boxes and bags are packaging, not ingredients or stock, unless the store sells them. */
export function isPackaging(names: readonly string[]): boolean {
  return names.some((n) =>
    /(?:^|[^\p{L}\p{M}])(?:packing|packaging|box|boxes|bags?|dibb[aeo]|पैकिंग|पैकेजिंग|डिब्ब[ाेों]*|बॉक्स|ಪ್ಯಾಕಿಂಗ್|ಬಾಕ್ಸ್|ಡಬ್ಬ)/iu.test(n.normalize("NFC")),
  );
}

/**
 * Rule 2. `match`: the store's items the spoken name could mean. A SPEND store's
 * ingredients often sound like its dishes ("paneer"), so only an exact name counts there.
 */
export function proposeBought(
  command: Bought,
  match: { items: readonly EntryItem[]; exact: boolean },
  ctx: EntryContext,
): VoiceActionAnswer {
  const items = match.items.slice(0, MAX_CHOICES);
  const packaging = isPackaging(command.names);
  if (ctx.method === "ITEM_COST" && !(packaging && items.length === 0)) {
    return answerFor("menu", items.map((i) => purchaseResult(i, command, ctx)), match.items.length, NO_ITEM, ctx.lang);
  }
  const total = command.per === "each" ? command.amountPaise * (command.qty ?? 1) : command.amountPaise;
  const spend = expenseResult(
    {
      amountPaise: total,
      category: packaging ? "packaging" : "stock",
      note: command.note ?? command.names[0] ?? null,
      day: command.day,
      monthly: false,
    },
    ctx,
  );
  const received = match.exact
    ? items.map((i) => purchaseResult(i, command, ctx)).filter((r): r is { proposal: VoiceProposal } => "proposal" in r)
    : [];
  return answerFor("expenses", [spend, ...received], 1, TOO_HIGH, ctx.lang);
}

// ─── Price ───────────────────────────────────────────────────────────────────

/** A new price this many times the old one, or this small a part of it, is pointed out (rule 3). */
const BIG_CHANGE = 3;

function priceResult(item: EntryItem, pricePaise: number, lang: ReplyLang): Result {
  const { name } = item;
  const now = formatINRCompact(item.pricePaise);
  const after = formatINRCompact(pricePaise);
  if (item.sizesHavePrices) {
    return {
      why: {
        "en-IN": `${name} has sizes with their own prices. Change them on the screen.`,
        "hi-IN": `${name} के हर साइज़ का अपना दाम है। स्क्रीन पर बदलें।`,
        "kn-IN": `${name} ಸೈಜ್‌ಗಳಿಗೆ ಬೇರೆ ಬೇರೆ ಬೆಲೆ ಇದೆ. ಸ್ಕ್ರೀನ್‌ನಲ್ಲಿ ಬದಲಾಯಿಸಿ.`,
      },
    };
  }
  if (item.pricePaise === pricePaise) {
    return {
      why: {
        "en-IN": `${name} is already ${now}.`,
        "hi-IN": `${name} का दाम पहले से ${now} है।`,
        "kn-IN": `${name} ಬೆಲೆ ಈಗಾಗಲೇ ${now} ಇದೆ.`,
      },
    };
  }
  const change: Say = {
    "en-IN": `${now} now, ${after} after this.`,
    "hi-IN": `अभी ${now}, इसके बाद ${after}।`,
    "kn-IN": `ಈಗ ${now}, ಇದರ ನಂತರ ${after}.`,
  };
  const details = [change[lang]];
  if (item.pricePaise > 0 && (pricePaise >= item.pricePaise * BIG_CHANGE || pricePaise * BIG_CHANGE <= item.pricePaise)) {
    const say: Say = {
      "en-IN": "That is a big change. Check the price.",
      "hi-IN": "यह बड़ा बदलाव है। दाम देख लें।",
      "kn-IN": "ಇದು ದೊಡ್ಡ ಬದಲಾವಣೆ. ಬೆಲೆ ಪರೀಕ್ಷಿಸಿ.",
    };
    details.push(say[lang]);
  }
  if (item.inOpenDrop) {
    const say: Say = {
      "en-IN": "Your pre-order keeps its own price. Change that on the pre-order.",
      "hi-IN": "आपके प्री-ऑर्डर का दाम नहीं बदलेगा। उसे प्री-ऑर्डर में बदलें।",
      "kn-IN": "ನಿಮ್ಮ ಪ್ರೀ-ಆರ್ಡರ್‌ನ ಬೆಲೆ ಬದಲಾಗುವುದಿಲ್ಲ. ಅದನ್ನು ಅಲ್ಲಿ ಬದಲಾಯಿಸಿ.",
    };
    details.push(say[lang]);
  }
  const title: Say = {
    "en-IN": `Change ${name} price to ${after}?`,
    "hi-IN": `${name} का दाम ${after} करें?`,
    "kn-IN": `${name} ಬೆಲೆ ${after} ಮಾಡಬೇಕಾ?`,
  };
  const done: Say = {
    "en-IN": `Done. ${name} is now ${after}.`,
    "hi-IN": `हो गया। ${name} अब ${after} का है।`,
    "kn-IN": `ಆಯ್ತು. ${name} ಈಗ ${after}.`,
  };
  return {
    proposal: {
      title: title[lang],
      details,
      label: "Yes, change price",
      done: done[lang],
      action: { type: "price", itemId: item.id, priceInRupees: paiseToRupees(pricePaise) },
    },
  };
}

export function proposePrice(pricePaise: number, items: readonly EntryItem[], lang: ReplyLang): VoiceActionAnswer {
  const results = items.slice(0, MAX_CHOICES).map((i) => priceResult(i, pricePaise, lang));
  return answerFor("menu", results, items.length, NO_ITEM, lang);
}

// ─── Offers ──────────────────────────────────────────────────────────────────

/** An offer as switching needs it. */
export type EntryOffer = { id: string; name: string; isActive: boolean; startsAt: Date | null; endsAt: Date | null };

/** Sales this deep are pointed out. */
const BIG_DISCOUNT = 50;

/** `items` null: everything. `otherOffersOn`: some other offer applies now. */
export function proposeOfferStart(
  command: Extract<VoiceEntryCommand, { kind: "offer_start" }>,
  items: readonly Pick<EntryItem, "id" | "name">[] | null,
  otherOffersOn: boolean,
  ctx: EntryContext,
): VoiceActionAnswer {
  const { lang } = ctx;
  const { percent, until } = command;
  const endsOn = until === "today" ? ctx.today : until === "tomorrow" ? ctx.tomorrow : null;
  const build = (item: Pick<EntryItem, "id" | "name"> | null): Result => {
    const off = `${percent}%`;
    const where: Say = {
      "en-IN": "In your online store, pre-orders and at the counter.",
      "hi-IN": "ऑनलाइन स्टोर, प्री-ऑर्डर और काउंटर पर।",
      "kn-IN": "ಆನ್‌ಲೈನ್ ಸ್ಟೋರ್, ಪ್ರೀ-ಆರ್ಡರ್ ಮತ್ತು ಕೌಂಟರ್‌ನಲ್ಲಿ.",
    };
    const when: Say = endsOn
      ? {
          "en-IN": `Starts now. Last day ${dayLabel(endsOn)}.`,
          "hi-IN": `अभी शुरू, आखिरी दिन ${dayLabel(endsOn)}।`,
          "kn-IN": `ಈಗ ಶುರು, ಕೊನೆಯ ದಿನ ${dayLabel(endsOn)}.`,
        }
      : {
          "en-IN": "Starts now and runs until you turn it off.",
          "hi-IN": "अभी शुरू, जब तक आप बंद न करें।",
          "kn-IN": "ಈಗ ಶುರು, ನೀವು ನಿಲ್ಲಿಸುವವರೆಗೆ.",
        };
    const details = [when[lang], where[lang]];
    if (percent >= BIG_DISCOUNT) {
      const say: Say = {
        "en-IN": "That is a big discount. Check the number.",
        "hi-IN": "यह बड़ी छूट है। संख्या देख लें।",
        "kn-IN": "ಇದು ದೊಡ್ಡ ರಿಯಾಯಿತಿ. ಸಂಖ್ಯೆ ಪರೀಕ್ಷಿಸಿ.",
      };
      details.push(say[lang]);
    }
    if (otherOffersOn) {
      const say: Say = {
        "en-IN": "You have another offer on. Buyers get the better one, not both.",
        "hi-IN": "आपका एक और ऑफ़र चालू है। ग्राहक को बेहतर वाला मिलेगा, दोनों नहीं।",
        "kn-IN": "ಇನ್ನೊಂದು ಆಫರ್ ಚಾಲ್ತಿಯಲ್ಲಿದೆ. ಗ್ರಾಹಕರಿಗೆ ಉತ್ತಮವಾದದ್ದು ಸಿಗುತ್ತದೆ, ಎರಡೂ ಅಲ್ಲ.",
      };
      details.push(say[lang]);
    }
    const title: Say = item
      ? {
          "en-IN": `Start ${off} off ${item.name}?`,
          "hi-IN": `${item.name} पर ${off} छूट शुरू करें?`,
          "kn-IN": `${item.name} ಮೇಲೆ ${off} ರಿಯಾಯಿತಿ ಶುರು ಮಾಡಬೇಕಾ?`,
        }
      : {
          "en-IN": `Start ${off} off everything?`,
          "hi-IN": `सब चीज़ों पर ${off} छूट शुरू करें?`,
          "kn-IN": `ಎಲ್ಲದರ ಮೇಲೆ ${off} ರಿಯಾಯಿತಿ ಶುರು ಮಾಡಬೇಕಾ?`,
        };
    const done: Say = {
      "en-IN": "Done. The offer is on.",
      "hi-IN": "हो गया। ऑफ़र चालू है।",
      "kn-IN": "ಆಯ್ತು. ಆಫರ್ ಶುರುವಾಗಿದೆ.",
    };
    return {
      proposal: {
        title: title[lang],
        details,
        label: "Yes, start offer",
        done: done[lang],
        action: {
          type: "offer_start",
          body: {
            name: `${off} off ${item?.name ?? "everything"}`.slice(0, OFFER_NAME_MAX).trim(),
            eligibility: item ? "ITEMS" : "ALL",
            eligibleItemIds: item ? [item.id] : [],
            minQty: 1,
            percentBps: percent * 100,
            endsOn,
          },
        },
      },
    };
  };
  const results = items === null ? [build(null)] : items.slice(0, MAX_CHOICES).map(build);
  return answerFor("offers", results, items?.length ?? 1, NO_ITEM, lang);
}

/** `offers`: what the spoken name matched, or every offer when none was said. */
export function proposeOfferSwitch(
  command: Extract<VoiceEntryCommand, { kind: "offer_switch" }>,
  offers: readonly EntryOffer[],
  now: Date,
  lang: ReplyLang,
): VoiceActionAnswer {
  const { on } = command;
  const named = command.names.length > 0;
  // No name said: only the ones it could be.
  const fits = named ? offers : offers.filter((o) => o.isActive !== on);
  const results = fits.slice(0, MAX_CHOICES).map((o): Result => {
    if (o.isActive === on) {
      return {
        why: on
          ? {
              "en-IN": `${o.name} is already on.`,
              "hi-IN": `${o.name} पहले से चालू है।`,
              "kn-IN": `${o.name} ಈಗಾಗಲೇ ಚಾಲ್ತಿಯಲ್ಲಿದೆ.`,
            }
          : {
              "en-IN": `${o.name} is already off.`,
              "hi-IN": `${o.name} पहले से बंद है।`,
              "kn-IN": `${o.name} ಈಗಾಗಲೇ ನಿಂತಿದೆ.`,
            },
      };
    }
    if (on && o.endsAt && o.endsAt.getTime() <= now.getTime()) {
      return {
        why: {
          "en-IN": `The dates of ${o.name} are over. Change them on the screen.`,
          "hi-IN": `${o.name} की तारीख निकल चुकी है। स्क्रीन पर बदलें।`,
          "kn-IN": `${o.name} ದಿನಾಂಕ ಮುಗಿದಿದೆ. ಸ್ಕ್ರೀನ್‌ನಲ್ಲಿ ಬದಲಾಯಿಸಿ.`,
        },
      };
    }
    const details: string[] = [];
    if (on && o.startsAt && o.startsAt.getTime() > now.getTime()) {
      const say: Say = {
        "en-IN": "It has a later start date, so buyers won't see it yet.",
        "hi-IN": "इसकी शुरू होने की तारीख आगे है, इसलिए ग्राहक को अभी नहीं दिखेगा।",
        "kn-IN": "ಇದರ ಶುರು ದಿನಾಂಕ ಮುಂದಿದೆ, ಗ್ರಾಹಕರಿಗೆ ಈಗಲೇ ಕಾಣುವುದಿಲ್ಲ.",
      };
      details.push(say[lang]);
    }
    const title: Say = on
      ? { "en-IN": `Turn on ${o.name}?`, "hi-IN": `${o.name} चालू करें?`, "kn-IN": `${o.name} ಶುರು ಮಾಡಬೇಕಾ?` }
      : { "en-IN": `Turn off ${o.name}?`, "hi-IN": `${o.name} बंद करें?`, "kn-IN": `${o.name} ನಿಲ್ಲಿಸಬೇಕಾ?` };
    const done: Say = on
      ? { "en-IN": `Done. ${o.name} is on.`, "hi-IN": `हो गया। ${o.name} चालू है।`, "kn-IN": `ಆಯ್ತು. ${o.name} ಶುರುವಾಗಿದೆ.` }
      : { "en-IN": `Done. ${o.name} is off.`, "hi-IN": `हो गया। ${o.name} बंद है।`, "kn-IN": `ಆಯ್ತು. ${o.name} ನಿಂತಿದೆ.` };
    return {
      proposal: {
        title: title[lang],
        details,
        label: on ? "Yes, turn on" : "Yes, turn off",
        done: done[lang],
        action: { type: "offer_switch", offerId: o.id, isActive: on },
      },
    };
  });
  const none: Say = named
    ? {
        "en-IN": "I can't find that offer.",
        "hi-IN": "वह ऑफ़र नहीं मिला।",
        "kn-IN": "ಆ ಆಫರ್ ಸಿಗಲಿಲ್ಲ.",
      }
    : on
      ? { "en-IN": "You have no offer to turn on.", "hi-IN": "चालू करने के लिए कोई ऑफ़र नहीं है।", "kn-IN": "ಶುರು ಮಾಡಲು ಯಾವ ಆಫರ್ ಇಲ್ಲ." }
      : { "en-IN": "No offer is on now.", "hi-IN": "अभी कोई ऑफ़र चालू नहीं है।", "kn-IN": "ಈಗ ಯಾವ ಆಫರ್ ಚಾಲ್ತಿಯಲ್ಲಿಲ್ಲ." };
  return answerFor("offers", results, fits.length, none, lang);
}
