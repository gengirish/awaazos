/**
 * Voice commands: ask a question, open a screen, or change an order or an item
 * from anywhere in the seller's app. Nothing here (or in the route that uses it)
 * writes anything: a change comes back as a proposal the seller taps to confirm
 * (rules in lib/voice-action.ts, and lib/voice-entry.ts for money, prices and offers).
 *
 * This module is pure and client-safe: the list of commands, the phrase matcher
 * and the sentences that come back. The Claude step is lib/voice-command-parse.ts,
 * the reads are lib/voice-command-server.ts, the route is /api/ai/command.
 *
 * Phrase matcher first, Claude second. The common phrases ("how many orders
 * today", "ऑर्डर खोलो") are answered without a model call: faster, free, and the
 * transcript goes no further. It only ever matches a WHOLE phrase, so "cancel
 * today's orders" can't be mistaken for "orders"; anything else goes to Claude.
 */

import type { StaffRole } from "@prisma/client";

import { appNavItemsForRole, type AppNavId } from "@/lib/app-nav";
import { formatINRCompact } from "@/lib/currency";
import { vocabularyForKind, type StoreKind } from "@/lib/store-vocabulary";
import {
  matchActionPhrase,
  type ReplyLang,
  type Say,
  type VoiceActionAnswer,
  type VoiceActionCommand,
  type VoiceProposal,
} from "@/lib/voice-action";
import { matchEntryPhrase, type VoiceEntryCommand } from "@/lib/voice-entry";

// ─── Commands ────────────────────────────────────────────────────────────────

/** Questions answered from the store's own rows. Also the tap fallback: one button each. */
export const VOICE_QUESTIONS = ["orders_today", "orders_waiting", "to_prepare", "to_collect", "sales_today"] as const;
export type VoiceQuestion = (typeof VOICE_QUESTIONS)[number];

/** Screens a command can open: the shell's destinations plus a few that sit under one. */
export const VOICE_SCREENS = [
  "orders",
  "menu",
  "store",
  "drops",
  "sell",
  "transactions",
  "analytics",
  "settings",
  "help",
  "prep_sheet",
  "new_drop",
  "expenses",
  "offers",
] as const satisfies readonly (AppNavId | "prep_sheet" | "new_drop" | "expenses" | "offers")[];
export type VoiceScreen = (typeof VOICE_SCREENS)[number];

export const VOICE_DAYS = ["today", "tomorrow"] as const;
export type VoiceDay = (typeof VOICE_DAYS)[number];

export type VoiceQuestionCommand =
  | { kind: Exclude<VoiceQuestion, "to_prepare"> }
  | { kind: "to_prepare"; day: VoiceDay };

export type VoicePlainCommand =
  | { kind: "open"; screen: VoiceScreen }
  /** Understood, but it would change something we don't change by voice. `screen` is where to do it by hand. */
  | { kind: "not_yet"; screen: VoiceScreen | null }
  | { kind: "unknown" };

export type VoiceCommand = VoiceQuestionCommand | VoicePlainCommand | VoiceActionCommand | VoiceEntryCommand;

/** What POST /api/ai/command answers with. */
export type VoiceCommandReply = {
  kind: VoiceCommand["kind"];
  /** Shown on screen, always. */
  text: string;
  /** The same thing in words a voice reads well. */
  speech: string;
  /** BCP-47 tag of the sentence, for the voice and for `lang` on screen. */
  lang: ReplyLang;
  link: { href: string; label: string } | null;
  /** Go to `link` straight away: the seller asked to open it. */
  go: boolean;
  /** A change to confirm (one), or to pick from first (several). Nothing is saved until the seller taps. */
  proposals: VoiceProposal[];
};

export function isPlainCommand(c: VoiceCommand): c is VoicePlainCommand {
  return c.kind === "open" || c.kind === "not_yet" || c.kind === "unknown";
}

export function isActionCommand(c: VoiceCommand): c is VoiceActionCommand {
  return c.kind === "order_step" || c.kind === "item_change";
}

export function isEntryCommand(c: VoiceCommand): c is VoiceEntryCommand {
  return (
    c.kind === "expense" ||
    c.kind === "bought" ||
    c.kind === "price_change" ||
    c.kind === "offer_start" ||
    c.kind === "offer_switch"
  );
}

// ─── Screens ─────────────────────────────────────────────────────────────────

/**
 * Where a screen lives and its name on screen, or null when this role isn't
 * shown it. Cosmetic, like the nav: each page still checks the role itself.
 */
export function voiceScreenLink(
  screen: VoiceScreen,
  role: StaffRole,
  kind: StoreKind,
): { href: string; label: string } | null {
  if (screen === "prep_sheet") return { href: "/orders/prep", label: vocabularyForKind(kind).prepSheet };
  if (screen === "new_drop") return role === "CASHIER" ? null : { href: "/drops/new", label: "New pre-order" };
  if (screen === "expenses") return role === "CASHIER" ? null : { href: "/analytics?tab=profit", label: "Profit" };
  if (screen === "offers") return role === "CASHIER" ? null : { href: "/settings/offers", label: "Offers" };
  const item = appNavItemsForRole(role, kind).find((i) => i.id === screen);
  return item ? { href: item.href, label: item.label } : null;
}

// ─── Phrase matcher ──────────────────────────────────────────────────────────

/** Lower case, punctuation to spaces, "%" to a word, single spaces. Keeps Indic vowel signs (\p{M}). */
export function normalisePhrase(transcript: string): string {
  return transcript
    .normalize("NFC")
    .toLowerCase()
    .replace(/['’\u200c\u200d]/g, "")
    .replace(/%/g, " percent ")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
}

const SCREEN_WORDS: Record<VoiceScreen, readonly string[]> = {
  orders: ["order", "orders", "ऑर्डर", "ऑर्डर्स", "ಆರ್ಡರ್", "ಆರ್ಡರ್ಸ್"],
  menu: ["menu", "products", "product list", "मेनू", "मेन्यू", "ಮೆನು"],
  store: ["store", "स्टोर", "ಸ್ಟೋರ್"],
  drops: ["pre order", "pre orders", "preorder", "preorders", "प्री ऑर्डर", "ಪ್ರೀ ಆರ್ಡರ್"],
  sell: ["sell", "counter", "काउंटर", "ಕೌಂಟರ್"],
  transactions: ["transactions", "transaction"],
  analytics: ["analytics"],
  settings: ["settings", "setting", "सेटिंग", "सेटिंग्स", "ಸೆಟ್ಟಿಂಗ್ಸ್"],
  help: ["help", "हेल्प", "ಹೆಲ್ಪ್"],
  prep_sheet: ["prep sheet", "packing list", "प्रेप शीट", "ಪ್ರೆಪ್ ಶೀಟ್"],
  new_drop: ["new pre order", "new preorder", "naya pre order", "नया प्री ऑर्डर", "hosa pre order"],
  expenses: ["expenses", "expense", "profit", "kharcha", "खर्चा", "खर्च", "ಖರ್ಚು"],
  offers: ["offers", "offer", "ऑफर", "ऑफ़र", "ಆಫರ್"],
};

const SCREEN_BY_WORDS = new Map<string, VoiceScreen>(
  VOICE_SCREENS.flatMap((s) => SCREEN_WORDS[s].map((w): [string, VoiceScreen] => [normalisePhrase(w), s])),
);

const OPEN_BEFORE = /^(?:please )?(?:open|show|go to|take me to)(?: (?:the|my|me))* (.+?)(?: (?:page|screen))?$/u;
const OPEN_AFTER =
  /^(.+?)(?: (?:page|screen))? (?:kholo|khol do|open karo|dikhao|dikha do|खोलो|खोल दो|ओपन करो|दिखाओ|दिखा दो|teri|teriri|open madi|torisi|ತೆರೆಯಿರಿ|ಓಪನ್ ಮಾಡಿ|ತೋರಿಸಿ)$/u;

const QUESTION_PHRASES: readonly { command: VoiceQuestionCommand; phrases: readonly string[] }[] = [
  {
    command: { kind: "orders_today" },
    phrases: [
      "how many orders today",
      "how many orders do i have today",
      "how many orders came today",
      "today's orders",
      "orders today",
      "aaj kitne order",
      "aaj kitne order aaye",
      "aaj kitne orders aaye",
      "aaj kitne order hain",
      "आज कितने ऑर्डर",
      "आज कितने ऑर्डर आए",
      "आज कितने ऑर्डर हैं",
      "ivattu eshtu order",
      "ivattu eshtu order bandide",
      "ಇವತ್ತು ಎಷ್ಟು ಆರ್ಡರ್",
      "ಇವತ್ತು ಎಷ್ಟು ಆರ್ಡರ್ ಬಂದಿದೆ",
    ],
  },
  {
    command: { kind: "orders_waiting" },
    phrases: [
      "what's pending",
      "what is pending",
      "pending orders",
      "how many orders are pending",
      "how many orders are waiting",
      "kitne order pending hain",
      "कितने ऑर्डर पेंडिंग हैं",
      "eshtu order pending ide",
      "ಎಷ್ಟು ಆರ್ಡರ್ ಪೆಂಡಿಂಗ್ ಇದೆ",
    ],
  },
  {
    command: { kind: "to_prepare", day: "today" },
    phrases: [
      "what do i make today",
      "what do i cook today",
      "what do i pack today",
      "what should i make today",
      "what to make today",
      "aaj kya banana hai",
      "aaj kya pack karna hai",
      "आज क्या बनाना है",
      "आज क्या पैक करना है",
      "ivattu enu madbeku",
      "ಇವತ್ತು ಏನು ಮಾಡಬೇಕು",
    ],
  },
  {
    command: { kind: "to_prepare", day: "tomorrow" },
    phrases: [
      "what do i make tomorrow",
      "what do i cook tomorrow",
      "what do i pack tomorrow",
      "what should i make tomorrow",
      "what to make tomorrow",
      "kal kya banana hai",
      "kal kya pack karna hai",
      "कल क्या बनाना है",
      "कल क्या पैक करना है",
      "naale enu madbeku",
      "ನಾಳೆ ಏನು ಮಾಡಬೇಕು",
    ],
  },
  {
    command: { kind: "to_collect" },
    phrases: [
      "how much is left to collect",
      "how much money is left to collect",
      "how much do i have to collect",
      "kitna paisa lena hai",
      "kitna paisa baaki hai",
      "कितना पैसा लेना है",
      "कितना पैसा बाकी है",
      "eshtu duddu barbeku",
      "ಎಷ್ಟು ದುಡ್ಡು ಬರಬೇಕು",
    ],
  },
  {
    command: { kind: "sales_today" },
    phrases: [
      "how much did i sell today",
      "what are today's sales",
      "today's sales",
      "sales today",
      "aaj ki sale",
      "aaj kitni sale hui",
      "आज की सेल",
      "आज कितनी सेल हुई",
      "ivattu eshtu sale aytu",
      "ಇವತ್ತು ಎಷ್ಟು ಸೇಲ್ ಆಯ್ತು",
    ],
  },
];

const QUESTION_BY_PHRASE = new Map<string, VoiceQuestionCommand>(
  QUESTION_PHRASES.flatMap(({ command, phrases }) =>
    phrases.map((p): [string, VoiceQuestionCommand] => [normalisePhrase(p), command]),
  ),
);

/** The command for a phrase we know word for word, else null (ask Claude). */
export function matchKnownPhrase(transcript: string): VoiceCommand | null {
  const phrase = normalisePhrase(transcript);
  const question = QUESTION_BY_PHRASE.get(phrase);
  if (question) return question;
  const target = OPEN_BEFORE.exec(phrase)?.[1] ?? OPEN_AFTER.exec(phrase)?.[1] ?? phrase;
  const screen = SCREEN_BY_WORDS.get(target);
  return screen ? { kind: "open", screen } : (matchActionPhrase(phrase) ?? matchEntryPhrase(phrase));
}

// ─── Replies ─────────────────────────────────────────────────────────────────

export function replyLang(voiceLang: string | null | undefined): ReplyLang {
  return voiceLang === "hi-IN" || voiceLang === "kn-IN" ? voiceLang : "en-IN";
}

/** The figures behind each answer, read by lib/voice-command-server.ts. */
export type VoiceFacts =
  | { kind: "orders_today"; count: number; toAccept: number }
  | { kind: "orders_waiting"; toAccept: number; toMake: number; toHandOver: number }
  | { kind: "to_prepare"; day: VoiceDay; ymd: string; items: { name: string; qty: number }[] }
  | { kind: "to_collect"; orders: number; paise: number }
  | { kind: "sales_today"; paise: number };

/** Items past this many are counted, not read out. */
export const PREP_ITEMS_SPOKEN = 6;

const RUPEES: Record<ReplyLang, string> = { "en-IN": "rupees", "hi-IN": "रुपये", "kn-IN": "ರೂಪಾಯಿ" };

/** "₹1,250" → "1,250 rupees": some voices skip the sign. Text only, no money maths. */
export function rupeesToSpeech(text: string, lang: ReplyLang): string {
  return text.replace(/₹\s?(\d[\d,]*(?:\.\d+)?)/g, (_m, n: string) => `${n} ${RUPEES[lang]}`);
}

function factsText(f: VoiceFacts, kind: StoreKind): Say {
  const food = kind === "food";
  switch (f.kind) {
    case "orders_today": {
      if (f.count === 0) {
        return {
          "en-IN": "No online orders yet today.",
          "hi-IN": "आज अभी तक कोई ऑनलाइन ऑर्डर नहीं आया।",
          "kn-IN": "ಇವತ್ತು ಇನ್ನೂ ಆನ್‌ಲೈನ್ ಆರ್ಡರ್ ಬಂದಿಲ್ಲ.",
        };
      }
      const wait = f.toAccept > 0;
      return {
        "en-IN": `${f.count} online ${f.count === 1 ? "order" : "orders"} today.${wait ? ` ${f.toAccept} to accept.` : ""}`,
        "hi-IN": `आज ${f.count} ऑनलाइन ऑर्डर।${wait ? ` ${f.toAccept} एक्सेप्ट करने हैं।` : ""}`,
        "kn-IN": `ಇವತ್ತು ${f.count} ಆನ್‌ಲೈನ್ ಆರ್ಡರ್.${wait ? ` ${f.toAccept} ಒಪ್ಪಿಕೊಳ್ಳಬೇಕು.` : ""}`,
      };
    }
    case "orders_waiting": {
      if (f.toAccept + f.toMake + f.toHandOver === 0) {
        return {
          "en-IN": "No orders are waiting.",
          "hi-IN": "कोई ऑर्डर बाकी नहीं है।",
          "kn-IN": "ಯಾವ ಆರ್ಡರ್ ಬಾಕಿ ಇಲ್ಲ.",
        };
      }
      return {
        "en-IN": `${f.toAccept} to accept, ${f.toMake} to ${food ? "make" : "pack"}, ${f.toHandOver} to hand over.`,
        "hi-IN": `${f.toAccept} एक्सेप्ट करने हैं, ${f.toMake} ${food ? "बनाने" : "पैक करने"} हैं, ${f.toHandOver} देने हैं।`,
        "kn-IN": `${f.toAccept} ಒಪ್ಪಿಕೊಳ್ಳಬೇಕು, ${f.toMake} ${food ? "ಮಾಡಬೇಕು" : "ಪ್ಯಾಕ್ ಮಾಡಬೇಕು"}, ${f.toHandOver} ಕೊಡಬೇಕು.`,
      };
    }
    case "to_prepare": {
      const tomorrow = f.day === "tomorrow";
      const day: Say = {
        "en-IN": tomorrow ? "tomorrow" : "today",
        "hi-IN": tomorrow ? "कल" : "आज",
        "kn-IN": tomorrow ? "ನಾಳೆ" : "ಇವತ್ತು",
      };
      if (f.items.length === 0) {
        return {
          "en-IN": `Nothing to ${food ? "make" : "pack"} for ${day["en-IN"]} yet.`,
          "hi-IN": `${day["hi-IN"]} के लिए अभी कुछ ${food ? "बनाना" : "पैक करना"} नहीं है।`,
          "kn-IN": `${day["kn-IN"]} ಇನ್ನೂ ಏನೂ ${food ? "ಮಾಡಬೇಕಿಲ್ಲ" : "ಪ್ಯಾಕ್ ಮಾಡಬೇಕಿಲ್ಲ"}.`,
        };
      }
      const list = f.items
        .slice(0, PREP_ITEMS_SPOKEN)
        .map((i) => `${i.qty} ${i.name}`)
        .join(", ");
      const rest = f.items.length - PREP_ITEMS_SPOKEN;
      return {
        "en-IN": `For ${day["en-IN"]}: ${list}${rest > 0 ? `, and ${rest} more on the list` : ""}.`,
        "hi-IN": `${day["hi-IN"]} के लिए: ${list}${rest > 0 ? `, और ${rest} चीज़ें लिस्ट में` : ""}।`,
        "kn-IN": `${day["kn-IN"]}: ${list}${rest > 0 ? `, ಇನ್ನೂ ${rest} ಪಟ್ಟಿಯಲ್ಲಿದೆ` : ""}.`,
      };
    }
    case "to_collect": {
      if (f.orders === 0) {
        return {
          "en-IN": "No money left to collect.",
          "hi-IN": "कोई पैसा लेना बाकी नहीं है।",
          "kn-IN": "ಯಾವ ಹಣವೂ ಬಾಕಿ ಇಲ್ಲ.",
        };
      }
      const amount = formatINRCompact(f.paise);
      return {
        "en-IN": `${amount} to collect from ${f.orders} ${f.orders === 1 ? "order" : "orders"}.`,
        "hi-IN": `${f.orders} ऑर्डर से ${amount} लेने हैं।`,
        "kn-IN": `${f.orders} ಆರ್ಡರ್‌ನಿಂದ ${amount} ಬರಬೇಕು.`,
      };
    }
    case "sales_today": {
      if (f.paise === 0) {
        return {
          "en-IN": "No sales yet today.",
          "hi-IN": "आज अभी तक कोई सेल नहीं हुई।",
          "kn-IN": "ಇವತ್ತು ಇನ್ನೂ ಮಾರಾಟ ಆಗಿಲ್ಲ.",
        };
      }
      const amount = formatINRCompact(f.paise);
      return {
        "en-IN": `${amount} in sales today.`,
        "hi-IN": `आज की सेल ${amount}।`,
        "kn-IN": `ಇವತ್ತಿನ ಮಾರಾಟ ${amount}.`,
      };
    }
  }
}

/** The answer to a question, with the screen that shows the same figures. */
export function factsReply(f: VoiceFacts, voiceLang: string, role: StaffRole, kind: StoreKind): VoiceCommandReply {
  const lang = replyLang(voiceLang);
  const text = factsText(f, kind)[lang];
  let link: VoiceCommandReply["link"];
  if (f.kind === "to_prepare") {
    const sheet = voiceScreenLink("prep_sheet", role, kind);
    link = sheet && { ...sheet, href: `${sheet.href}?date=${f.ymd}` };
  } else {
    link = voiceScreenLink(f.kind === "sales_today" ? "transactions" : "orders", role, kind);
  }
  return { kind: f.kind, text, speech: rupeesToSpeech(text, lang), lang, link, go: false, proposals: [] };
}

const TAP_TO_CONFIRM: Say = {
  "en-IN": "Tap yes to confirm.",
  "hi-IN": "पक्का करने के लिए हाँ वाला बटन दबाएँ।",
  "kn-IN": "ಖಚಿತಪಡಿಸಲು ಹೌದು ಬಟನ್ ಒತ್ತಿ.",
};

/** A change to confirm, or why there is none. The link is the screen to do it on by hand. */
export function actionReply(
  kind: (VoiceActionCommand | VoiceEntryCommand)["kind"],
  answer: VoiceActionAnswer,
  lang: ReplyLang,
  role: StaffRole,
  store: StoreKind,
): VoiceCommandReply {
  const speech = rupeesToSpeech(answer.text, lang);
  return {
    kind,
    text: answer.text,
    speech: answer.proposals.length === 1 ? `${speech} ${TAP_TO_CONFIRM[lang]}` : speech,
    lang,
    link: voiceScreenLink(answer.screen, role, store),
    go: false,
    proposals: answer.proposals,
  };
}

/** Replies that need no figures: open a screen, not by voice yet, not understood. */
export function plainReply(
  command: VoicePlainCommand,
  voiceLang: string,
  role: StaffRole,
  kind: StoreKind,
): VoiceCommandReply {
  const lang = replyLang(voiceLang);
  const reply = (say: Say, link: VoiceCommandReply["link"], go = false): VoiceCommandReply => ({
    kind: command.kind,
    text: say[lang],
    speech: say[lang],
    lang,
    link,
    go,
    proposals: [],
  });

  switch (command.kind) {
    case "open": {
      const link = voiceScreenLink(command.screen, role, kind);
      if (!link) {
        return reply(
          {
            "en-IN": "That screen is for the store's owner or manager.",
            "hi-IN": "यह स्क्रीन सिर्फ़ मालिक या मैनेजर के लिए है।",
            "kn-IN": "ಈ ಸ್ಕ್ರೀನ್ ಮಾಲೀಕರು ಅಥವಾ ಮ್ಯಾನೇಜರ್‌ಗೆ ಮಾತ್ರ.",
          },
          null,
        );
      }
      return reply(
        {
          "en-IN": `Opening ${link.label}.`,
          "hi-IN": `${link.label} खोल रहे हैं।`,
          "kn-IN": `${link.label} ತೆರೆಯುತ್ತಿದೆ.`,
        },
        link,
        true,
      );
    }
    case "not_yet":
      return reply(
        {
          "en-IN": "I can't change that by voice yet. Please do it on the screen.",
          "hi-IN": "यह बदलाव अभी बोलकर नहीं हो सकता। स्क्रीन पर करें।",
          "kn-IN": "ಈ ಬದಲಾವಣೆ ಮಾತಿನಲ್ಲಿ ಇನ್ನೂ ಆಗುವುದಿಲ್ಲ. ಸ್ಕ್ರೀನ್‌ನಲ್ಲಿ ಮಾಡಿ.",
        },
        command.screen ? voiceScreenLink(command.screen, role, kind) : null,
      );
    case "unknown":
      return reply(
        {
          "en-IN": "I didn't get that. Try one of the questions below.",
          "hi-IN": "समझ नहीं आया। नीचे से कोई सवाल चुनें।",
          "kn-IN": "ಅರ್ಥವಾಗಲಿಲ್ಲ. ಕೆಳಗಿನ ಪ್ರಶ್ನೆ ಆರಿಸಿ.",
        },
        null,
      );
  }
}

/** Button text for the tap fallback. Buttons follow the app's language, English. */
export function questionLabel(q: VoiceQuestion, kind: StoreKind): string {
  switch (q) {
    case "orders_today":
      return "How many orders today?";
    case "orders_waiting":
      return "What's pending?";
    case "to_prepare":
      return kind === "food" ? "What do I make today?" : "What do I pack today?";
    case "to_collect":
      return "How much is left to collect?";
    case "sales_today":
      return "What are today's sales?";
  }
}

/** An example to say, in the mic's language. */
export function examplePhrase(voiceLang: string): string {
  switch (replyLang(voiceLang)) {
    case "hi-IN":
      return "आज कितने ऑर्डर आए";
    case "kn-IN":
      return "ಇವತ್ತು ಎಷ್ಟು ಆರ್ಡರ್ ಬಂದಿದೆ";
    default:
      return "How many orders today";
  }
}

/** A change to say, in the mic's language. */
export function exampleChange(voiceLang: string): string {
  switch (replyLang(voiceLang)) {
    case "hi-IN":
      return "ऑर्डर 42 रेडी है";
    case "kn-IN":
      return "ಆರ್ಡರ್ 42 ರೆಡಿ ಇದೆ";
    default:
      return "Order 42 is ready";
  }
}
