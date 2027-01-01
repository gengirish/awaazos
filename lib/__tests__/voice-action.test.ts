import { describe, expect, it } from "vitest";

import type { BoardOrder } from "@/lib/drops-board";
import {
  matchActionPhrase,
  matchSpokenItem,
  MAX_CHOICES,
  proposeItemChange,
  proposeOrderStep,
  shortOrderNumber,
  VOICE_ORDER_STEPS,
  voiceActionRequest,
  type VoiceItem,
  type VoiceItemChange,
  type VoiceOrderStep,
} from "@/lib/voice-action";
import { exampleChange, matchKnownPhrase, normalisePhrase } from "@/lib/voice-command";

const step = (s: VoiceOrderStep, number: number | null = 42) => ({ kind: "order_step", step: s, number }) as const;

describe("matchActionPhrase", () => {
  it.each([
    ["Order 42 is ready", step("mark_ready")],
    ["mark order #42 paid", step("mark_paid")],
    ["mark order number 42 as paid", step("mark_paid")],
    ["Accept order 42", step("confirm")],
    ["order 42 out for delivery", step("dispatch")],
    ["order 42 picked up", step("deliver")],
    ["order 42 ready hai", step("mark_ready")],
    ["ऑर्डर नंबर 42 रेडी है", step("mark_ready")],
    ["ಆರ್ಡರ್ 42 ರೆಡಿ ಇದೆ", step("mark_ready")],
    ["Samosa is sold out", { kind: "item_change", change: { type: "sold_out" }, names: ["samosa"] }],
    ["masala chai khatam ho gaya", { kind: "item_change", change: { type: "sold_out" }, names: ["masala chai"] }],
    ["samosa 20 left", { kind: "item_change", change: { type: "set", qty: 20 }, names: ["samosa"] }],
  ])("%s", (phrase, command) => {
    expect(matchKnownPhrase(phrase)).toEqual(command);
  });

  // A question, a "not", an undo, a cancel, or more than one thing is never a pattern's to decide.
  it.each([
    "is order 42 paid",
    "order 42 is not paid",
    "order 42 not ready",
    "order 42 paid hai kya",
    "cancel order 42",
    "refund order 42",
    "orders 41 and 42 ready",
    "all orders ready",
    "is samosa sold out",
    "what is sold out",
    "samosa is not sold out",
    "samosa and vada sold out",
    "everything is sold out",
    "how many samosa 20 left",
    "samosa 999999 left",
  ])("leaves %j alone", (phrase) => {
    expect(matchActionPhrase(normalisePhrase(phrase))).toBeNull();
  });

  it("knows the example it shows in each language", () => {
    for (const lang of ["en-IN", "hi-IN", "kn-IN"]) expect(matchKnownPhrase(exampleChange(lang)), lang).toEqual(step("mark_ready"));
  });
});

const order = (over: Partial<BoardOrder> = {}): BoardOrder => ({
  id: "o1",
  dropId: null,
  billNumber: "AWZ-20270101-0042",
  createdAt: "2027-01-01T05:00:00.000Z",
  customerName: "Priya Sharma",
  customerPhone: "+919848054331",
  fulfilmentType: "PICKUP",
  fulfilmentStatus: "CONFIRMED",
  deliveryAddress: "12 Lake Road",
  notes: null,
  paymentMethod: "UPI",
  paymentStatus: "PENDING",
  upiRef: null,
  subtotalPaise: 30_000,
  deliveryFeePaise: 0,
  totalPaise: 30_000,
  displayState: "AWAITING_PAYMENT",
  holdsStock: true,
  bucket: "preparing",
  items: [],
  ...over,
});
const notFrozen = () => false;

describe("proposeOrderStep", () => {
  it("proposes the one order, with its bill number and amount but no phone or address", () => {
    const a = proposeOrderStep(step("mark_ready"), [order(), order({ id: "o2", billNumber: "AWZ-20270101-0043" })], notFrozen, "en-IN");
    expect(a.text).toBe("Mark order 42 ready?");
    expect(a.proposals).toHaveLength(1);
    expect(a.proposals[0]).toMatchObject({
      details: ["AWZ-20270101-0042 · Priya · ₹300"],
      action: { type: "order", orderId: "o1", dropId: null, step: "mark_ready" },
    });
    expect(JSON.stringify(a)).not.toMatch(/9848054331|Lake Road|Sharma/);
  });

  it("offers both when two days share a number, oldest first, and only those the step applies to", () => {
    const a = proposeOrderStep(
      step("mark_ready"),
      [
        order({ id: "today" }),
        order({ id: "yesterday", billNumber: "AWZ-20261231-0042", createdAt: "2026-12-31T05:00:00.000Z" }),
        order({ id: "gone", billNumber: "AWZ-20261230-0042", fulfilmentStatus: "DELIVERED", bucket: "done" }),
      ],
      notFrozen,
      "en-IN",
    );
    expect(a.proposals.map((p) => p.action.type === "order" && p.action.orderId)).toEqual(["yesterday", "today"]);
  });

  it("lists what fits when no number was said, up to a few", () => {
    const many = Array.from({ length: MAX_CHOICES + 3 }, (_, i) => order({ id: `o${i}`, billNumber: `AWZ-20270101-000${i}` }));
    expect(proposeOrderStep(step("mark_ready", null), many, notFrozen, "en-IN").proposals).toHaveLength(MAX_CHOICES);
    expect(proposeOrderStep(step("mark_ready", null), [], notFrozen, "en-IN").text).toBe("No order is waiting for that.");
  });

  it("says why when there is nothing to confirm", () => {
    const say = (o: BoardOrder[], s: VoiceOrderStep, frozen = notFrozen) => proposeOrderStep(step(s), o, frozen, "en-IN");
    expect(say([], "mark_ready")).toMatchObject({ text: "I can't find order 42.", proposals: [] });
    for (const a of [
      say([order({ fulfilmentStatus: "CANCELLED", displayState: "CANCELLED", bucket: "done" })], "deliver"),
      say([order({ paymentStatus: "PAID", displayState: "PAID" })], "mark_paid"),
      say([order({ fulfilmentType: "DELIVERY" })], "mark_ready"),
      // The buyer asked to cancel: nothing else until the seller answers.
      say([order({ cancelRequestedAt: "2027-01-01T06:00:00.000Z", bucket: "new" })], "mark_ready"),
      // Waiting for an online payment.
      say([order({ fulfilmentStatus: "PLACED", bucket: "awaiting_online" })], "confirm"),
      // A locked pre-order.
      say([order({ dropId: "d1", fulfilmentStatus: "PLACED" })], "confirm", () => true),
    ]) {
      expect(a).toMatchObject({ text: expect.stringContaining("can't be changed that way"), proposals: [] });
    }
  });

  it("says what handing over does to the money", () => {
    const details = (o: Partial<BoardOrder>) => proposeOrderStep(step("deliver"), [order(o)], notFrozen, "en-IN").proposals[0]!.details;
    expect(details({ paymentMethod: "CASH" })).toContain("This also records ₹300 cash as received.");
    expect(details({ paymentMethod: "CASH", advancePaidPaise: 10_000 })).toContain("This also records ₹200 cash as received.");
    expect(details({})).toContain("₹300 is still to be paid.");
    expect(details({ paymentStatus: "PAID" })).toHaveLength(1);
  });

  it("shows the amount before marking it paid, in every language", () => {
    for (const lang of ["en-IN", "hi-IN", "kn-IN"] as const) {
      const [p] = proposeOrderStep(step("mark_paid"), [order()], notFrozen, lang).proposals;
      expect(p!.title).toContain("₹300");
      expect(p!.details).toHaveLength(2);
    }
  });

  it("reads the number off the bill", () => {
    expect(shortOrderNumber("AWZ-20270101-0042")).toBe(42);
    expect(shortOrderNumber("DEMO")).toBeNull();
  });
});

describe("voiceActionRequest", () => {
  it("only makes the requests the screens' own buttons make", () => {
    expect(voiceActionRequest({ type: "order", orderId: "o1", dropId: null, step: "mark_paid" })).toEqual({
      url: "/api/storefront-orders/o1",
      method: "PATCH",
      body: { action: "mark_paid" },
    });
    expect(voiceActionRequest({ type: "order", orderId: "o1", dropId: "d1", step: "deliver" }).url).toBe("/api/drops/d1/orders/o1");
    expect(voiceActionRequest({ type: "availability", itemId: "m1", isAvailable: false })).toEqual({
      url: "/api/menu/m1",
      method: "PATCH",
      body: { isAvailable: false },
    });
    expect(voiceActionRequest({ type: "stock", itemId: "m1", change: { adjust: -5 } })).toEqual({
      url: "/api/menu/m1/stock",
      method: "POST",
      body: { adjust: -5 },
    });
  });

  it("has no step that takes money back or undoes anything", () => {
    for (const s of ["cancel", "refund_now", "reject_payment", "mark_unpaid", "undeliver", "unready", "uncancel"]) {
      expect(VOICE_ORDER_STEPS).not.toContain(s);
    }
  });
});

const MENU = [
  { id: "samosa", name: "Samosa", aliases: [] },
  { id: "psamosa", name: "Paneer Samosa", aliases: [] },
  { id: "tikka", name: "Paneer Tikka", aliases: [] },
  { id: "mchai", name: "Masala Chai", aliases: ["chai"] },
  { id: "gchai", name: "Ginger Chai", aliases: ["chai"] },
  { id: "hindi", name: "जलेबी", aliases: [] },
];

describe("matchSpokenItem", () => {
  const ids = (...names: string[]) => matchSpokenItem(names, MENU, normalisePhrase).items.map((i) => i.id);
  it("takes an exact name alone, whatever else contains it", () => {
    expect(matchSpokenItem(["SAMOSA"], MENU, normalisePhrase)).toMatchObject({ exact: true, items: [{ id: "samosa" }] });
    expect(ids("समोसा", "samosa")).toEqual(["samosa"]);
    expect(ids("जलेबी", "jalebi")).toEqual(["hindi"]);
  });
  it("offers every item that shares an alias or a word", () => {
    expect(ids("chai")).toEqual(["mchai", "gchai"]);
    expect(ids("paneer")).toEqual(["psamosa", "tikka"]);
  });
  it("forgives a plural or a mishearing, and marks it as a guess", () => {
    expect(ids("samosas")[0]).toBe("samosa");
    expect(matchSpokenItem(["paneer tika"], MENU, normalisePhrase)).toMatchObject({ exact: false, items: [{ id: "tikka" }] });
  });
  it("finds nothing rather than something unrelated", () => {
    expect(ids("biryani")).toEqual([]);
    expect(ids("")).toEqual([]);
  });
});

const item = (over: Partial<VoiceItem> = {}): VoiceItem => ({
  id: "m1",
  name: "Samosa",
  isAvailable: true,
  hasSizes: false,
  stockLeft: null,
  inOpenDrop: false,
  ...over,
});

describe("proposeItemChange", () => {
  const propose = (change: VoiceItemChange, ...items: VoiceItem[]) => proposeItemChange(change, items, "en-IN");

  it("sold out and back on sale, with what the tap won't do", () => {
    expect(propose({ type: "sold_out" }, item()).proposals[0]).toMatchObject({
      title: "Mark Samosa sold out?",
      details: [],
      action: { type: "availability", itemId: "m1", isAvailable: false },
    });
    expect(propose({ type: "sold_out" }, item({ inOpenDrop: true })).proposals[0]!.details[0]).toContain("pre-order still sells it");
    expect(propose({ type: "sold_out" }, item({ isAvailable: false }))).toMatchObject({ text: "Samosa is already sold out.", proposals: [] });
    expect(propose({ type: "on_sale" }, item({ isAvailable: false, stockLeft: 0 })).proposals[0]!.details[0]).toContain("No stock is left");
  });

  it("stock: shows before and after, never below zero", () => {
    expect(propose({ type: "add", qty: 10 }, item({ stockLeft: 5 })).proposals[0]).toMatchObject({
      details: ["5 left now, 15 after this."],
      action: { change: { adjust: 10 } },
    });
    expect(propose({ type: "remove", qty: 9 }, item({ stockLeft: 5 })).proposals[0]).toMatchObject({
      details: ["5 left now, 0 after this."],
      action: { change: { adjust: -9 } },
    });
    expect(propose({ type: "set", qty: 0 }, item({ stockLeft: 5 })).proposals[0]!.action).toMatchObject({ change: { set: 0 } });
  });

  it("stock: says when it starts counting, and can't add to what isn't counted or has sizes", () => {
    expect(propose({ type: "set", qty: 20 }, item()).proposals[0]!.details[0]).toContain("starts counting stock");
    expect(propose({ type: "add", qty: 5 }, item())).toMatchObject({ proposals: [], text: expect.stringContaining("isn't counted") });
    expect(propose({ type: "set", qty: 5 }, item({ hasSizes: true }))).toMatchObject({ proposals: [], text: expect.stringContaining("sizes or colours") });
  });

  it("asks which when several fit, and never picks for the seller", () => {
    const a = propose({ type: "sold_out" }, item(), item({ id: "m2", name: "Paneer Samosa", isAvailable: false }), item({ id: "m3", name: "Mini Samosa" }));
    expect(a.text).toBe("Which one? Tap it.");
    expect(a.proposals).toHaveLength(2);
    expect(propose({ type: "sold_out" }).text).toContain("can't find that item");
  });
});
