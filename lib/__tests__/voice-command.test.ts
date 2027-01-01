import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: {}, requireEnv: () => "test" }));

import { APP_NAV_ITEMS } from "@/lib/app-nav";
import {
  examplePhrase,
  factsReply,
  matchKnownPhrase,
  plainReply,
  PREP_ITEMS_SPOKEN,
  questionLabel,
  rupeesToSpeech,
  voiceScreenLink,
  VOICE_QUESTIONS,
  VOICE_SCREENS,
} from "@/lib/voice-command";
import { guardPriceTalk, scrubTranscript, toVoiceCommand } from "@/lib/voice-command-parse";
import { pickReplyVoice } from "@/lib/voice-reply";

describe("matchKnownPhrase", () => {
  it.each([
    ["How many orders today?", { kind: "orders_today" }],
    ["aaj kitne order aaye", { kind: "orders_today" }],
    ["आज कितने ऑर्डर आए?", { kind: "orders_today" }],
    ["What’s pending", { kind: "orders_waiting" }],
    ["kal kya banana hai", { kind: "to_prepare", day: "tomorrow" }],
    ["open the orders page", { kind: "open", screen: "orders" }],
    ["Orders", { kind: "open", screen: "orders" }],
    ["go to my store", { kind: "open", screen: "store" }],
    ["menu kholo", { kind: "open", screen: "menu" }],
    ["सेटिंग्स खोलो", { kind: "open", screen: "settings" }],
    ["ಮೆನು ತೆರೆಯಿರಿ", { kind: "open", screen: "menu" }],
    ["open pre-orders", { kind: "open", screen: "drops" }],
    ["new pre-order", { kind: "open", screen: "new_drop" }],
  ])("%s", (phrase, command) => {
    expect(matchKnownPhrase(phrase)).toEqual(command);
  });

  // The matcher must never answer a request to change something as if it were a question.
  it.each([
    "cancel order 42",
    "cancel today's orders",
    "add samosa 20 rupees to the menu",
    "how many orders yesterday",
    "open order 42",
    "don't open orders",
    "",
  ])("leaves %j alone", (phrase) => {
    expect(matchKnownPhrase(phrase)).toBeNull();
  });

  it("knows every question button and every example without a model call", () => {
    for (const kind of ["food", "goods"] as const) {
      for (const q of VOICE_QUESTIONS) expect(matchKnownPhrase(questionLabel(q, kind))?.kind, q).toBe(q);
    }
    for (const lang of ["en-IN", "hi-IN", "kn-IN"]) {
      expect(matchKnownPhrase(examplePhrase(lang)), lang).toEqual({ kind: "orders_today" });
    }
  });
});

describe("voiceScreenLink", () => {
  it("covers every destination of the shell", () => {
    for (const item of APP_NAV_ITEMS) expect(VOICE_SCREENS).toContain(item.id);
    for (const s of VOICE_SCREENS) expect(voiceScreenLink(s, "OWNER", "food"), s).not.toBeNull();
  });

  it("doesn't send a cashier to a manager's screen", () => {
    for (const s of ["menu", "drops", "new_drop", "transactions", "analytics", "expenses", "offers"] as const) {
      expect(voiceScreenLink(s, "CASHIER", "food"), s).toBeNull();
    }
    const reply = plainReply({ kind: "open", screen: "analytics" }, "en-IN", "CASHIER", "food");
    expect(reply).toMatchObject({ go: false, link: null });
  });

  it("uses the store's own words", () => {
    expect(voiceScreenLink("menu", "OWNER", "goods")?.label).toBe("Products");
    expect(voiceScreenLink("prep_sheet", "OWNER", "goods")?.label).toBe("Packing list");
  });
});

describe("replies", () => {
  it("only an open command navigates by itself", () => {
    expect(plainReply({ kind: "open", screen: "orders" }, "en-IN", "OWNER", "food")).toMatchObject({
      text: "Opening Orders.",
      link: { href: "/orders" },
      go: true,
    });
    expect(plainReply({ kind: "not_yet", screen: "orders" }, "en-IN", "OWNER", "food")).toMatchObject({
      link: { href: "/orders" },
      go: false,
    });
    expect(factsReply({ kind: "sales_today", paise: 0 }, "en-IN", "OWNER", "food").go).toBe(false);
  });

  it("says money in words but shows the sign", () => {
    const r = factsReply({ kind: "to_collect", orders: 3, paise: 125_000 }, "en-IN", "OWNER", "food");
    expect(r.text).toBe("₹1,250 to collect from 3 orders.");
    expect(r.speech).toBe("1,250 rupees to collect from 3 orders.");
    expect(rupeesToSpeech("₹12.50", "hi-IN")).toBe("12.50 रुपये");
  });

  it("answers in the mic's language, or English for one we have no sentences in", () => {
    const facts = { kind: "orders_today", count: 5, toAccept: 2 } as const;
    expect(factsReply(facts, "en-IN", "OWNER", "food").text).toBe("5 online orders today. 2 to accept.");
    expect(factsReply(facts, "hi-IN", "OWNER", "food")).toMatchObject({ lang: "hi-IN", text: expect.stringContaining("5") });
    expect(factsReply(facts, "kn-IN", "OWNER", "food").lang).toBe("kn-IN");
    expect(factsReply(facts, "te-IN", "OWNER", "food").lang).toBe("en-IN");
  });

  it("reads a few items and counts the rest", () => {
    const items = Array.from({ length: PREP_ITEMS_SPOKEN + 2 }, (_, i) => ({ name: `Item${i}`, qty: i + 1 }));
    const r = factsReply({ kind: "to_prepare", day: "tomorrow", ymd: "2027-01-02", items }, "en-IN", "OWNER", "food");
    expect(r.text).toContain("For tomorrow: 1 Item0, 2 Item1");
    expect(r.text).toContain("and 2 more on the list");
    expect(r.text).not.toContain(`Item${PREP_ITEMS_SPOKEN}`);
    expect(r.link?.href).toBe("/orders/prep?date=2027-01-02");
  });
});

describe("toVoiceCommand", () => {
  it("keeps only what we have", () => {
    expect(toVoiceCommand({ command: "open", screen: "orders" })).toEqual({ kind: "open", screen: "orders" });
    expect(toVoiceCommand({ command: "open", screen: "payroll" })).toEqual({ kind: "unknown" });
    expect(toVoiceCommand({ command: "change", screen: "orders" })).toEqual({ kind: "not_yet", screen: "orders" });
    expect(toVoiceCommand({ command: "to_prepare" })).toEqual({ kind: "to_prepare", day: "today" });
    expect(() => toVoiceCommand({ command: "delete_everything" })).toThrow();
  });

  it("maps a change, and hands back one it can't complete", () => {
    expect(toVoiceCommand({ command: "order_step", step: "ready", order_number: 42 })).toEqual({
      kind: "order_step",
      step: "mark_ready",
      number: 42,
    });
    expect(toVoiceCommand({ command: "order_step", step: "paid", order_number: -1 })).toMatchObject({ step: "mark_paid", number: null });
    expect(toVoiceCommand({ command: "order_step", step: "cancelled" })).toEqual({ kind: "not_yet", screen: "orders" });
    expect(toVoiceCommand({ command: "stock_add", item: "समोसा", item_latin: "samosa", quantity: 10 })).toEqual({
      kind: "item_change",
      change: { type: "add", qty: 10 },
      names: ["समोसा", "samosa"],
    });
    expect(toVoiceCommand({ command: "stock_set", item: "samosa", quantity: 0 })).toMatchObject({ change: { type: "set", qty: 0 } });
    for (const input of [
      { command: "stock_add", item: "samosa" },
      { command: "stock_add", item: "samosa", quantity: 0 },
      { command: "stock_set", item: "samosa", quantity: 1e9 },
      { command: "item_sold_out" },
    ]) {
      expect(toVoiceCommand(input)).toEqual({ kind: "not_yet", screen: "menu" });
    }
  });
});

describe("toVoiceCommand: money, prices and offers", () => {
  it("turns rupees into whole paise", () => {
    expect(toVoiceCommand({ command: "expense", rupees: 500.5, category: "gas_power", note: "gas", day: "yesterday" })).toEqual({
      kind: "expense",
      amountPaise: 50_050,
      category: "gas_power",
      note: "gas",
      day: "yesterday",
      monthly: false,
    });
    expect(toVoiceCommand({ command: "expense", rupees: 500, category: "bribes" })).toMatchObject({ category: "other", day: "today" });
    expect(toVoiceCommand({ command: "set_price", item: "samosa", rupees: 25 })).toEqual({ kind: "price_change", names: ["samosa"], pricePaise: 2_500 });
    expect(toVoiceCommand({ command: "bought", item: "onion", quantity: 5, rupees: 40, rupees_for: "each", note: "5 kilo onion" })).toMatchObject({
      qty: 5,
      amountPaise: 4_000,
      per: "each",
    });
    expect(toVoiceCommand({ command: "start_offer", percent: 10, day: "today" })).toEqual({ kind: "offer_start", percent: 10, names: null, until: "today" });
    expect(toVoiceCommand({ command: "offer_off" })).toEqual({ kind: "offer_switch", on: false, names: [] });
  });

  it("hands back what it can't be sure of", () => {
    for (const [input, screen] of [
      [{ command: "expense", category: "rent" }, "expenses"],
      [{ command: "expense", rupees: 0, category: "rent" }, "expenses"],
      [{ command: "expense", rupees: 1e9, category: "rent" }, "expenses"],
      [{ command: "expense", rupees: 10.005, category: "rent" }, "expenses"],
      [{ command: "expense", rupees: 500, day: "tomorrow" }, "expenses"],
      [{ command: "bought", item: "onion", quantity: 1.5, rupees: 40, rupees_for: "each" }, "expenses"],
      [{ command: "bought", rupees: 40 }, "expenses"],
      [{ command: "set_price", rupees: 25 }, "menu"],
      [{ command: "set_price", item: "samosa", rupees: 200_000 }, "menu"],
      [{ command: "start_offer", item: "samosa" }, "offers"],
      [{ command: "start_offer", percent: 95 }, "offers"],
    ] as const) {
      expect(toVoiceCommand(input), JSON.stringify(input)).toEqual({ kind: "not_yet", screen });
    }
    // Half a kilo is money spent, but never half a piece in stock.
    expect(toVoiceCommand({ command: "bought", item: "onion", quantity: 1.5, rupees: 60 })).toMatchObject({ qty: null, per: "all" });
    expect(toVoiceCommand({ command: "stock_add", item: "samosa", quantity: 1.5 })).toEqual({ kind: "not_yet", screen: "menu" });
  });
});

describe("guardPriceTalk", () => {
  it("ends a sale said for today tonight", () => {
    const sale = { kind: "offer_start", percent: 10, names: null, until: null } as const;
    for (const t of ["aaj sab pe das percent off", "10% off today", "ಇವತ್ತು ಎಲ್ಲದರ ಮೇಲೆ 10% ಆಫ್"]) {
      expect(guardPriceTalk(sale, t), t).toMatchObject({ until: "today" });
    }
    for (const t of ["10% off everything", "aaj se 10 percent off", "10% off from today"]) expect(guardPriceTalk(sale, t), t).toBe(sale);
  });
  it("never lets a difference become the price", () => {
    const price = { kind: "price_change", names: ["samosa"], pricePaise: 500 } as const;
    expect(guardPriceTalk(price, "samosa 5 rupaye badha do")).toEqual({ kind: "not_yet", screen: "menu" });
    expect(guardPriceTalk(price, "samosa 5 rupaye ka kar do")).toBe(price);
  });
  const set = { kind: "item_change", change: { type: "set", qty: 20 }, names: ["samosa"] } as const;
  it("never lets a price become a stock count", () => {
    for (const t of ["samosa bele ippattu rupayi madi", "samosa ₹20", "समोसा का दाम 20 करो", "ಸಮೋಸ ಬೆಲೆ 20 ಮಾಡಿ", "make samosa 20 rupees", "samosa pachees ka kar do"]) {
      expect(guardPriceTalk(set, t), t).toEqual({ kind: "not_yet", screen: "menu" });
    }
  });
  it("leaves stock, sold out and orders alone", () => {
    for (const t of ["20 samosa left", "samosa 20 bache hain", "rajma curry 20 left", "samosa ka stock 20 kar do"]) expect(guardPriceTalk(set, t), t).toBe(set);
    const sold = { kind: "item_change", change: { type: "sold_out" }, names: ["x"] } as const;
    expect(guardPriceTalk(sold, "20 rupees wala samosa khatam")).toBe(sold);
    const paid = { kind: "order_step", step: "mark_paid", number: 4 } as const;
    expect(guardPriceTalk(paid, "order 4 ke 300 rupaye mil gaye")).toBe(paid);
  });
});

describe("scrubTranscript", () => {
  it("removes phone numbers, UPI ids and the board's buyers", () => {
    const out = scrubTranscript("mark Priya's order paid, call 98480 54331 or priya@okaxis", ["Priya Sharma", null]);
    expect(out).toBe("mark [name] order paid, call [removed] or [removed]");
  });

  it("leaves order numbers and ordinary words", () => {
    expect(scrubTranscript("order 42 do paid", ["Do Ek"])).toBe("order 42 do paid");
  });
});

describe("pickReplyVoice", () => {
  const v = (lang: string, localService: boolean) => ({ lang, localService });
  it("only picks a voice on the device, in the right language", () => {
    expect(pickReplyVoice([], "hi-IN")).toBe("unlisted");
    expect(pickReplyVoice([v("hi-IN", false), v("en-IN", true)], "hi-IN")).toBeNull();
    expect(pickReplyVoice([v("en-US", true), v("en_IN", true)], "en-IN")).toEqual(v("en_IN", true));
    expect(pickReplyVoice([v("en-US", true)], "en-IN")).toEqual(v("en-US", true));
  });
});
