import { describe, expect, it } from "vitest";

import type { BoardOrder } from "@/lib/drops-board";
import {
  ASK_WINDOW_MS,
  HANDS_FREE_START,
  handsFreeListenLang,
  handsFreeQueue,
  handsFreeStep,
  handsFreeTotals,
  matchHandsFree,
  type HandsFreeEvent,
  type HandsFreeOrder,
  type HandsFreeState,
} from "@/lib/hands-free";

// 12:00 IST on 1 January 2027.
const NOW = new Date("2027-01-01T06:30:00.000Z");

function order(n: number, over: Partial<BoardOrder> = {}): BoardOrder {
  return {
    id: `o${n}`,
    dropId: null,
    billNumber: `AWZ-20270101-${String(n).padStart(4, "0")}`,
    createdAt: `2027-01-01T0${n}:00:00.000Z`,
    customerName: "Priya Secret",
    customerPhone: "+919848054331",
    fulfilmentType: "PICKUP",
    fulfilmentStatus: "CONFIRMED",
    deliveryAddress: null,
    notes: null,
    paymentMethod: "CASH",
    paymentStatus: "PENDING",
    upiRef: null,
    subtotalPaise: 10_000,
    deliveryFeePaise: 0,
    totalPaise: 10_000,
    displayState: "PAY_ON_DELIVERY",
    holdsStock: true,
    bucket: "preparing",
    items: [{ id: `i${n}`, dropItemId: null, name: "Samosa", qty: n, priceInPaise: 1_000, totalPaise: 1_000 }],
    ...over,
  };
}

/** Runs events one after another, as the dialog does. `at` = ms after NOW. */
function run(orders: HandsFreeOrder[], events: (HandsFreeEvent | [HandsFreeEvent, number])[], lang: "en-IN" | "hi-IN" | "kn-IN" = "en-IN") {
  let state: HandsFreeState = HANDS_FREE_START;
  let last = handsFreeStep(state, { kind: "start" }, { orders, isFrozen: () => false, lang, now: NOW });
  state = last.state;
  for (const e of events) {
    const [event, at] = Array.isArray(e) ? e : [e, 0];
    last = handsFreeStep(state, event, { orders, isFrozen: () => false, lang, now: new Date(NOW.getTime() + at) });
    state = last.state;
  }
  return last;
}

const queue = (...orders: BoardOrder[]) => handsFreeQueue(orders, []);

describe("matchHandsFree", () => {
  it.each([
    ["Next", "next"],
    ["next order please", "next"],
    ["Okay, ready.", "ready"],
    ["It's ready", "ready"],
    ["तैयार है", "ready"],
    ["हाँ", "yes"],
    ["Yes!", "yes"],
    ["नहीं", "no"],
    ["Undo", "undo"],
    ["what's left", "total"],
    ["बंद करो", "stop"],
    ["फिर से", "repeat"],
  ])("%s → %s", (said, kind) => {
    expect(matchHandsFree(said)).toEqual({ kind });
  });

  it("goes to an order by number, and asks when told it is ready", () => {
    expect(matchHandsFree("order 42")).toEqual({ kind: "order", number: 42, ready: false });
    expect(matchHandsFree("order number 42 is ready")).toEqual({ kind: "order", number: 42, ready: true });
  });

  it.each([
    "the rice is ready to be served",
    "yes mummy I am coming",
    "is it ready",
    "not ready",
    "next time don't do that",
    "order 42 paid",
    "order 42 delivered",
    "accept order 42",
    "cancel",
    "",
  ])("ignores %j", (said) => {
    expect(matchHandsFree(said)).toBeNull();
  });
});

describe("handsFreeQueue", () => {
  it("keeps only the To make orders, soonest first", () => {
    const orders = [
      order(1, { dropId: "sat" }),
      order(2),
      order(3, { fulfilAt: "2027-01-01T07:00:00.000Z" }),
      order(4, { bucket: "new" }),
      order(5, { bucket: "ready" }),
    ];
    const q = handsFreeQueue(orders, [{ id: "sat", fulfilmentStartsAt: "2027-01-02T11:30:00.000Z" }]);
    expect(q.map((o) => o.id)).toEqual(["o2", "o3", "o1"]);
  });

  it("adds up what is left by name", () => {
    expect(handsFreeTotals([order(1), order(2)])).toEqual([{ name: "Samosa", qty: 3 }]);
  });
});

describe("handsFreeStep", () => {
  it("reads number, items, time and note, never who it is for", () => {
    const q = queue(order(1, { fulfilAt: "2027-01-01T11:30:00.000Z", notes: " less spicy " }));
    expect(run(q, []).say).toBe("Order 1. 1 Samosa. Pickup, today 5:00 pm. Note: less spicy");
    for (const lang of ["en-IN", "hi-IN", "kn-IN"] as const) {
      expect(run(q, [], lang).say).not.toMatch(/Priya|98480/);
    }
  });

  it("moves along the list and stops at its ends", () => {
    const q = queue(order(1), order(2));
    expect(run(q, [{ kind: "next" }]).say).toContain("Order 2.");
    expect(run(q, [{ kind: "next" }, { kind: "next" }]).say).toBe("That was the last order.");
    expect(run(q, [{ kind: "back" }]).say).toBe("This is the first order.");
    expect(run(q, [{ kind: "order", number: 2, ready: false }]).state.orderId).toBe("o2");
    expect(run(q, [{ kind: "order", number: 9, ready: false }]).say).toBe("Order 9 isn't on this list.");
    expect(run([], []).say).toBe("Nothing left on this list.");
  });

  it("saves ready only after a yes", () => {
    const q = queue(order(1), order(2));
    const asked = run(q, [{ kind: "ready" }]);
    expect(asked.say).toBe("Mark order 1 ready? Say yes or no.");
    expect(asked.save).toBeUndefined();
    expect(run(q, [{ kind: "ready" }, { kind: "yes" }]).save).toEqual({ id: "o1", label: "1", action: "mark_ready" });
    expect(run(q, [{ kind: "order", number: 2, ready: true }, { kind: "yes" }]).save?.id).toBe("o2");
    expect(run(q, [{ kind: "tap_ready" }]).save?.id).toBe("o1");
  });

  it("a yes that answers nothing, or not this, saves nothing", () => {
    const q = queue(order(1), order(2));
    expect(run(q, [{ kind: "yes" }])).toMatchObject({ say: null });
    for (const events of [
      [{ kind: "yes" }],
      [{ kind: "ready" }, { kind: "no" }, { kind: "yes" }],
      [{ kind: "ready" }, { kind: "next" }, { kind: "yes" }],
      [{ kind: "ready" }, { kind: "total" }, { kind: "yes" }],
      [{ kind: "ready" }, [{ kind: "yes" }, ASK_WINDOW_MS + 1]],
      [{ kind: "ready" }, [{ kind: "yes" }, ASK_WINDOW_MS + 1], { kind: "yes" }],
    ] as (HandsFreeEvent | [HandsFreeEvent, number])[][]) {
      expect(run(q, events).save, JSON.stringify(events)).toBeUndefined();
    }
  });

  it("does not save when the order asked about has left the list", () => {
    const asked = run(queue(order(1), order(2)), [{ kind: "ready" }]);
    const step = handsFreeStep(asked.state, { kind: "yes" }, {
      orders: queue(order(2)),
      isFrozen: () => false,
      lang: "en-IN",
      now: NOW,
    });
    expect(step.save).toBeUndefined();
    expect(step.say).toContain("Order 2.");
  });

  it("does not ask about a number two orders share", () => {
    const q = queue(order(2), order(3, { billNumber: "AWZ-20261231-0002" }));
    const step = run(q, [{ kind: "order", number: 2, ready: true }]);
    expect(step.state.askedAt).toBeNull();
  });

  it("a delivery is never marked ready here, by voice or tap", () => {
    const q = queue(order(1, { fulfilmentType: "DELIVERY" }));
    expect(run(q, [{ kind: "ready" }]).say).toContain("is a delivery");
    expect(run(q, [{ kind: "ready" }, { kind: "yes" }]).save).toBeUndefined();
    expect(run(q, [{ kind: "tap_ready" }]).save).toBeUndefined();
  });

  it("reads the next order once one is ready, and undo puts it back", () => {
    const asked = run(queue(order(1), order(2)), [{ kind: "ready" }, { kind: "yes" }]);
    const ctx = { isFrozen: () => false, lang: "en-IN" as const, now: NOW };
    const saved = handsFreeStep(
      asked.state,
      { kind: "saved", action: "mark_ready", id: "o1", label: "1" },
      { ...ctx, orders: queue(order(2)) },
    );
    expect(saved.say).toMatch(/^Order 1 is ready\. Order 2\./);
    const undo = handsFreeStep(saved.state, { kind: "undo" }, { ...ctx, orders: queue(order(2)) });
    expect(undo.save).toEqual({ id: "o1", label: "1", action: "unready" });
    const back = handsFreeStep(
      undo.state,
      { kind: "saved", action: "unready", id: "o1", label: "1" },
      { ...ctx, orders: queue(order(1), order(2)) },
    );
    expect(back.state).toMatchObject({ orderId: "o1", lastReady: null });
    expect(handsFreeStep(back.state, { kind: "undo" }, { ...ctx, orders: [] }).save).toBeUndefined();
  });

  it("no word saves anything but ready and its undo", () => {
    const q = queue(order(1), order(2));
    for (const kind of ["next", "back", "repeat", "ready", "no", "undo", "total", "stop"] as const) {
      expect(run(q, [{ kind }]).save, kind).toBeUndefined();
    }
  });
});

it("listens in Hindi for a Hindi store and in English for the rest", () => {
  expect(["hi-IN", "en-IN", "kn-IN", "te-IN"].map(handsFreeListenLang)).toEqual(["hi-IN", "en-IN", "en-IN", "en-IN"]);
});
