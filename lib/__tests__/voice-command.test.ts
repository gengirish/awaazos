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
import { scrubTranscript, toVoiceCommand } from "@/lib/voice-command-parse";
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
    "mark order 42 paid",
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
    for (const s of ["menu", "drops", "new_drop", "transactions", "analytics"] as const) {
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
