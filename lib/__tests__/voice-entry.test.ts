import { describe, expect, it } from "vitest";

import { expenseCreateSchema } from "@/lib/expense-schema";
import { receiveStockSchema } from "@/lib/stock-purchase-schema";
import { voiceActionRequest, type VoiceActionAnswer } from "@/lib/voice-action";
import { matchKnownPhrase } from "@/lib/voice-command";
import {
  isRelativePrice,
  managersOnly,
  proposeBought,
  proposeExpense,
  proposeOfferStart,
  proposeOfferSwitch,
  proposePrice,
  type EntryContext,
  type EntryItem,
  type EntryOffer,
  type VoiceEntryCommand,
} from "@/lib/voice-entry";
import { menuItemUpdateSchema } from "@/lib/zod-menu";
import { offerToggleSchema, offerUpsertSchema } from "@/lib/zod-offers";

const KITCHEN: EntryContext = {
  lang: "en-IN",
  store: "food",
  method: "SPEND",
  today: "2027-01-02",
  yesterday: "2027-01-01",
  tomorrow: "2027-01-03",
};
const GOODS: EntryContext = { ...KITCHEN, store: "goods", method: "ITEM_COST" };

const item = (over: Partial<EntryItem> = {}): EntryItem => ({
  id: "m1",
  name: "Samosa",
  pricePaise: 2_000,
  hasSizes: false,
  sizesHavePrices: false,
  stockLeft: 5,
  inOpenDrop: false,
  ...over,
});

/** What the tap sends must be something the route accepts. */
function requestOf(a: VoiceActionAnswer, i = 0) {
  return voiceActionRequest(a.proposals[i]!.action);
}

describe("matchEntryPhrase, through matchKnownPhrase", () => {
  it.each<[string, VoiceEntryCommand]>([
    ["Spent ₹500 on gas", { kind: "expense", amountPaise: 50_000, category: "gas_power", note: null, day: "today", monthly: false }],
    ["I paid 800 rupees for packaging yesterday", { kind: "expense", amountPaise: 80_000, category: "packaging", note: null, day: "yesterday", monthly: false }],
    ["Samosa price 25", { kind: "price_change", names: ["samosa"], pricePaise: 2_500 }],
    ["change masala chai price to ₹15", { kind: "price_change", names: ["masala chai"], pricePaise: 1_500 }],
    ["bought 20 sarees at 450 each", { kind: "bought", names: ["sarees"], qty: 20, amountPaise: 45_000, per: "each", note: "20 sarees", day: "today" }],
    ["10% off everything today", { kind: "offer_start", percent: 10, names: null, until: "today" }],
    ["give 15 percent off samosa", { kind: "offer_start", percent: 15, names: ["samosa"], until: null }],
    ["stop the weekly plan offer", { kind: "offer_switch", on: false, names: ["weekly plan"] }],
    ["turn on weekly plan offer", { kind: "offer_switch", on: true, names: ["weekly plan"] }],
  ])("%s", (phrase, command) => {
    expect(matchKnownPhrase(phrase)).toEqual(command);
  });

  // Anything that isn't plainly one entry is Claude's to read, or nobody's.
  it.each([
    "spent 500 on gas and 200 on packaging",
    "spent 500 on constructor",
    "spent ₹1,500 on gas", // the comma splits the number: never read it as 500
    "how much did i spend on gas",
    "samosa price ₹1,500",
    "samosa price 12.50",
    "samosa price 0",
    "is samosa price 25",
    "what is samosa price",
    "samosa and vada price 25",
    "increase samosa price by 5",
    "10 rupees off samosa",
    "95% off everything",
    "10% off on orders above 500",
    "stop all offer",
    "bought 20 sarees",
  ])("leaves %j alone", (phrase) => {
    expect(matchKnownPhrase(phrase)).toBeNull();
  });
});

describe("isRelativePrice", () => {
  it("knows a difference from a new price", () => {
    for (const t of ["increase samosa by 5", "raise price by ₹5", "samosa 5 rupaye badha do", "samosa 5 kam karo", "samosa 5 rupayi jasti madi", "समोसा 5 रुपये बढ़ा दो", "make samosa 5 rupees more"]) {
      expect(isRelativePrice(t), t).toBe(true);
    }
    for (const t of ["samosa ka daam badha ke 25 kar do", "samosa price 25", "samosa 25 ka kar do", "reduce samosa to 15 rupees", "samosa bele 20 madi"]) {
      expect(isRelativePrice(t), t).toBe(false);
    }
  });
});

describe("proposeExpense", () => {
  const expense = { kind: "expense", amountPaise: 50_050, category: "gas_power", note: "gas cylinder", day: "yesterday", monthly: false } as const;

  it("shows the amount, category, day and note, and sends what the Profit screen sends", () => {
    const a = proposeExpense(expense, KITCHEN);
    expect(a.text).toBe("Add an expense of ₹500.50?");
    expect(a.proposals[0]!.details).toEqual(["Gas and electricity · 01/01/2027 · gas cylinder"]);
    const r = requestOf(a);
    expect(r).toMatchObject({ url: "/api/expenses", method: "POST" });
    expect(expenseCreateSchema.parse(r.body)).toMatchObject({ amountInRupees: 500.5, spentOn: "2027-01-01", repeatsMonthly: false });
  });

  it("says so when it repeats", () => {
    const [p] = proposeExpense({ ...expense, category: "rent", monthly: true }, KITCHEN).proposals;
    expect(p!.details).toContain("Counts every month until you stop it.");
    expect(p!.action).toMatchObject({ body: { repeatsMonthly: true } });
  });

  it("doesn't count stock twice in a store that uses cost prices", () => {
    expect(proposeExpense({ ...expense, category: "stock" }, KITCHEN).proposals[0]!.details[0]).toContain("Ingredients");
    expect(proposeExpense({ ...expense, category: "stock" }, GOODS)).toMatchObject({ proposals: [], text: expect.stringContaining("cost price") });
  });

  it("refuses an amount over the limit", () => {
    expect(proposeExpense({ ...expense, amountPaise: 100_000_001 }, KITCHEN).proposals).toEqual([]);
  });
});

describe("proposeBought", () => {
  const bought = { kind: "bought", names: ["samosa"], qty: 20, amountPaise: 45_000, per: "each", note: "20 samosa", day: "today" } as const;
  const one = (over: Partial<EntryItem> = {}, exact = true) => ({ items: [item(over)], exact });

  it("goods: stock received, with its cost", () => {
    const a = proposeBought(bought, one(), GOODS);
    expect(a.text).toBe("Add 20 Samosa to stock as bought?");
    expect(a.proposals[0]!.details).toEqual(["5 left now, 25 after this.", "₹450 each, ₹9,000 in all. ₹450 becomes its cost price."]);
    const r = requestOf(a);
    expect(r).toMatchObject({ url: "/api/menu/m1/purchases", method: "POST" });
    expect(receiveStockSchema.parse(r.body)).toEqual({ lines: [{ qty: 20 }], costInRupees: 450 });
  });

  it("goods: a total is split only when it divides exactly", () => {
    expect(requestOf(proposeBought({ ...bought, amountPaise: 900_000, per: "all" }, one(), GOODS)).body).toMatchObject({ costInRupees: 450 });
    const odd = proposeBought({ ...bought, qty: 3, amountPaise: 10_000, per: "all" }, one(), GOODS);
    expect(odd.proposals[0]!.details[1]).toContain("doesn't divide evenly by 3");
    expect(requestOf(odd).body).toEqual({ lines: [{ qty: 3 }] });
  });

  it("goods: says why it can't", () => {
    const why = (c: Partial<typeof bought> | { qty: null }, over: Partial<EntryItem> = {}) => {
      const a = proposeBought({ ...bought, ...c }, one(over), GOODS);
      expect(a.proposals).toEqual([]);
      return a.text;
    };
    expect(why({ qty: null })).toContain("How many Samosa");
    expect(why({}, { hasSizes: true })).toContain("sizes or colours");
    expect(why({}, { stockLeft: null })).toContain("isn't counted");
    expect(proposeBought(bought, { items: [], exact: false }, GOODS).text).toContain("can't find that item");
  });

  it("kitchen: money spent on ingredients, even when a dish sounds like it", () => {
    const a = proposeBought({ ...bought, qty: 5, amountPaise: 4_000, note: "5 kilo paneer" }, one({ name: "Paneer Tikka" }, false), KITCHEN);
    expect(a.text).toBe("Add an expense of ₹200?");
    expect(a.proposals).toHaveLength(1);
    expect(a.proposals[0]!.details[0]).toBe("Ingredients · 02/01/2027 · 5 kilo paneer");
  });

  it("boxes are packaging in either kind of store, unless the store sells them", () => {
    const boxes = { ...bought, names: ["पैकिंग के डिब्बे", "packing ke dibbe"], qty: null, amountPaise: 25_000, per: "all", note: null } as const;
    for (const ctx of [KITCHEN, GOODS]) {
      const a = proposeBought(boxes, { items: [], exact: false }, ctx);
      expect(a.proposals[0]!.action).toMatchObject({ type: "expense", body: { category: "packaging", amountInRupees: 250 } });
    }
    const sold = proposeBought({ ...bought, names: ["gift box"] }, one({ name: "Gift Box" }), GOODS);
    expect(sold.proposals.map((p) => p.action.type)).toEqual(["purchase"]);
  });

  it("kitchen: offers both when it is an item they sell, and the seller picks", () => {
    const a = proposeBought(bought, one(), KITCHEN);
    expect(a.text).toBe("Which one? Tap it.");
    expect(a.proposals.map((p) => p.action.type)).toEqual(["expense", "purchase"]);
    expect(a.proposals[1]!.details).toContain("This is not added to your expenses.");
  });
});

describe("proposePrice", () => {
  it("shows the price now and after", () => {
    const a = proposePrice(2_500, [item()], "en-IN");
    expect(a.text).toBe("Change Samosa price to ₹25?");
    expect(a.proposals[0]!.details).toEqual(["₹20 now, ₹25 after this."]);
    const r = requestOf(a);
    expect(r).toMatchObject({ url: "/api/menu/m1", method: "PATCH" });
    expect(menuItemUpdateSchema.parse(r.body)).toEqual({ priceInRupees: 25 });
  });

  it("points out a big change and a pre-order that keeps its own price", () => {
    const details = (paise: number, over: Partial<EntryItem> = {}) => proposePrice(paise, [item(over)], "en-IN").proposals[0]!.details;
    expect(details(500)).toContain("That is a big change. Check the price.");
    expect(details(6_000)).toContain("That is a big change. Check the price.");
    expect(details(5_900)).toHaveLength(1);
    expect(details(2_500, { inOpenDrop: true })[1]).toContain("pre-order keeps its own price");
  });

  it("says why it can't, and asks which when several fit", () => {
    expect(proposePrice(2_000, [item()], "en-IN")).toMatchObject({ text: "Samosa is already ₹20.", proposals: [] });
    expect(proposePrice(2_500, [item({ hasSizes: true, sizesHavePrices: true })], "en-IN").text).toContain("sizes with their own prices");
    const two = proposePrice(2_500, [item(), item({ id: "m2", name: "Mini Samosa" })], "en-IN");
    expect(two).toMatchObject({ text: "Which one? Tap it." });
    expect(two.proposals).toHaveLength(2);
    // One of two already costs that: still the seller's pick, never ours.
    expect(proposePrice(2_000, [item(), item({ id: "m2", pricePaise: 1_000 })], "en-IN").text).toBe("Which one? Tap it.");
  });
});

describe("offers", () => {
  const start = { kind: "offer_start", percent: 10, names: null, until: "today" } as const;

  it("starts a simple sale the Offers screen accepts", () => {
    const a = proposeOfferStart(start, null, false, KITCHEN);
    expect(a.text).toBe("Start 10% off everything?");
    expect(a.proposals[0]!.details[0]).toBe("Starts now. Last day 02/01/2027.");
    expect(offerUpsertSchema.parse(requestOf(a).body)).toMatchObject({
      name: "10% off everything",
      eligibility: "ALL",
      percentBps: 1_000,
      minQty: 1,
      endsOn: "2027-01-02",
      isActive: true,
    });
    const one = proposeOfferStart({ ...start, percent: 50, names: ["samosa"], until: null }, [item()], true, KITCHEN);
    expect(one.proposals[0]!.details).toEqual([
      "Starts now and runs until you turn it off.",
      expect.stringContaining("at the counter"),
      "That is a big discount. Check the number.",
      expect.stringContaining("another offer on"),
    ]);
    expect(offerUpsertSchema.parse(requestOf(one).body)).toMatchObject({ eligibility: "ITEMS", eligibleItemIds: ["m1"], endsOn: null });
  });

  it("an item it can't find is never everything", () => {
    expect(proposeOfferStart({ ...start, names: ["biryani"] }, [], false, KITCHEN)).toMatchObject({ proposals: [], text: expect.stringContaining("can't find") });
  });

  const NOW = new Date("2027-01-02T06:00:00.000Z");
  const offer = (over: Partial<EntryOffer> = {}): EntryOffer => ({ id: "f1", name: "Weekly Plan", isActive: true, startsAt: null, endsAt: null, ...over });
  const flip = (on: boolean, offers: EntryOffer[], names = ["weekly plan"]) =>
    proposeOfferSwitch({ kind: "offer_switch", on, names }, offers, NOW, "en-IN");

  it("switches one offer off and on", () => {
    const a = flip(false, [offer()]);
    expect(a.text).toBe("Turn off Weekly Plan?");
    const r = requestOf(a);
    expect(r).toMatchObject({ url: "/api/offers/f1", method: "PATCH" });
    expect(offerToggleSchema.parse(r.body)).toEqual({ isActive: false });
    expect(flip(true, [offer({ isActive: false })]).text).toBe("Turn on Weekly Plan?");
  });

  it("says why there is nothing to switch", () => {
    expect(flip(true, [offer()]).text).toBe("Weekly Plan is already on.");
    expect(flip(true, [offer({ isActive: false, endsAt: NOW })]).text).toContain("dates of Weekly Plan are over");
    expect(flip(false, []).text).toBe("I can't find that offer.");
    expect(flip(false, [offer({ isActive: false })], []).text).toBe("No offer is on now.");
  });

  it("with no name said, offers only the ones it could be", () => {
    expect(flip(false, [offer(), offer({ id: "f2", isActive: false }), offer({ id: "f3" })], []).proposals).toHaveLength(2);
  });
});

it("answers in every language, with the amount in it", () => {
  for (const lang of ["hi-IN", "kn-IN"] as const) {
    const ctx = { ...GOODS, lang };
    expect(proposeExpense({ kind: "expense", amountPaise: 50_000, category: "rent", note: null, day: "today", monthly: true }, ctx).text).toContain("₹500");
    expect(proposePrice(2_500, [item()], lang).text).toContain("₹25");
    expect(managersOnly("menu", lang)).toMatchObject({ proposals: [], text: expect.not.stringContaining("Only") });
  }
});
