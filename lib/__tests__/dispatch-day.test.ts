import { describe, expect, it } from "vitest";

import {
  dayProducts,
  dispatchDayOf,
  istDayBounds,
  istDayOf,
  parseDispatchDay,
  recipientSizesText,
  shiftDay,
  type DayOrderInput,
  type DayProduct,
} from "@/lib/dispatch-day";
import { PREP_NO_SIZE_LABEL } from "@/lib/drops-board";

describe("day keys (IST)", () => {
  it("accepts real calendar days only", () => {
    expect(parseDispatchDay("2026-12-06")).toBe("2026-12-06");
    expect(parseDispatchDay("2026-02-30")).toBeNull();
    expect(parseDispatchDay("06/12/2026")).toBeNull();
    expect(parseDispatchDay("")).toBeNull();
    expect(parseDispatchDay(null)).toBeNull();
  });

  it("reads the IST calendar day of an instant", () => {
    // 18:29 UTC is 23:59 IST the same day; 18:30 UTC is midnight IST the next.
    expect(istDayOf(new Date("2026-12-05T18:29:00Z"))).toBe("2026-12-05");
    expect(istDayOf(new Date("2026-12-05T18:30:00Z"))).toBe("2026-12-06");
  });

  it("bounds a day from IST midnight to IST midnight", () => {
    const { start, end } = istDayBounds("2026-12-06");
    expect(start.toISOString()).toBe("2026-12-05T18:30:00.000Z");
    expect(end.toISOString()).toBe("2026-12-06T18:30:00.000Z");
  });

  it("shifts across month and year ends", () => {
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDay("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("dispatchDayOf", () => {
  const placed = "2026-12-04T05:00:00Z"; // Fri 10:30 IST

  it("puts a pre-order's order on the day its handover starts", () => {
    // Handover starts Sat 23:30 IST and runs past midnight: it counts on Saturday.
    expect(dispatchDayOf({ dropId: "d1", createdAt: placed }, "2026-12-06T18:00:00Z")).toBe("2026-12-06");
  });

  it("puts a menu order on its slot's day, even just after midnight IST", () => {
    expect(dispatchDayOf({ dropId: null, fulfilAt: "2026-12-06T18:45:00Z", createdAt: placed })).toBe("2026-12-07");
  });

  it("puts a menu order with no time chosen on the day it was placed", () => {
    expect(dispatchDayOf({ dropId: null, fulfilAt: null, createdAt: placed })).toBe("2026-12-04");
  });
});

type O = DayOrderInput & { label: string };

function order(id: string, items: DayOrderInput["items"], extra: Partial<O> = {}): O {
  return {
    id,
    label: id,
    createdAt: `2026-12-04T0${id.length % 10}:00:00Z`,
    holdsStock: true,
    displayState: "PAID",
    fulfilmentType: "PICKUP",
    deliveryLocality: null,
    items,
    ...extra,
  };
}

const products: DayProduct[] = [
  { id: "brownie", name: "Brownie", emoji: null, category: "Desserts", sortOrder: 0, sizes: [] },
  { id: "sourdough", name: "Sourdough", emoji: "🍞", category: "Breads", sortOrder: 1, sizes: [] },
  { id: "focaccia", name: "Focaccia", emoji: null, category: "Breads", sortOrder: 0, sizes: [] },
  { id: "plain", name: "Plain cookie", emoji: null, category: null, sortOrder: 0, sizes: [] },
  {
    id: "shirt",
    name: "Linen shirt",
    emoji: null,
    category: "Clothes",
    sortOrder: 0,
    sizes: [
      { id: "m", label: "M" },
      { id: "l", label: "L" },
    ],
  },
];

describe("dayProducts", () => {
  it("adds up one item ordered through a pre-order and as a menu order", () => {
    const rows = dayProducts(
      [
        order("a", [{ menuItemId: "sourdough", name: "Sourdough", qty: 4 }]),
        order("bb", [{ menuItemId: "sourdough", name: "Sourdough", qty: 6 }]),
      ],
      products,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: "sourdough", name: "Sourdough", emoji: "🍞", qty: 10, free: 0 });
    expect(rows[0]!.recipients.map((r) => [r.order.label, r.qty])).toEqual([
      ["a", 4],
      ["bb", 6],
    ]);
  });

  it("leaves out cancelled orders and ones that no longer hold stock", () => {
    const rows = dayProducts(
      [
        order("a", [{ menuItemId: "brownie", name: "Brownie", qty: 2 }]),
        order("bb", [{ menuItemId: "brownie", name: "Brownie", qty: 5 }], { displayState: "CANCELLED" }),
        order("ccc", [{ menuItemId: "brownie", name: "Brownie", qty: 7 }], { holdsStock: false, displayState: "EXPIRED" }),
      ],
      products,
    );
    expect(rows[0]!.qty).toBe(2);
    expect(rows[0]!.recipients).toHaveLength(1);
  });

  it("follows the menu order: category A–Z, blanks last, then sortOrder; gone items after", () => {
    const rows = dayProducts(
      [
        order("a", [
          { menuItemId: null, name: "Old tart", qty: 1 },
          { menuItemId: "plain", name: "Plain cookie", qty: 1 },
          { menuItemId: "brownie", name: "Brownie", qty: 1 },
          { menuItemId: "sourdough", name: "Sourdough", qty: 1 },
          { menuItemId: "focaccia", name: "Focaccia", qty: 1 },
        ]),
      ],
      products,
    );
    expect(rows.map((r) => r.name)).toEqual(["Focaccia", "Sourdough", "Brownie", "Plain cookie", "Old tart"]);
    expect(rows[4]!.key).toBe("name:Old tart");
  });

  it("splits by size in the seller's order, per row and per recipient", () => {
    const rows = dayProducts(
      [
        order("a", [
          { menuItemId: "shirt", variantId: "l", name: "Linen shirt – L", qty: 1 },
          { menuItemId: "shirt", variantId: "m", name: "Linen shirt – M", qty: 2 },
        ]),
        order("bb", [{ menuItemId: "shirt", variantId: null, name: "Linen shirt", qty: 1 }]),
      ],
      products,
    );
    expect(rows[0]!.sizes).toEqual([
      { variantId: "m", label: "M", qty: 2 },
      { variantId: "l", label: "L", qty: 1 },
      { variantId: null, label: PREP_NO_SIZE_LABEL, qty: 1 },
    ]);
    expect(recipientSizesText(rows[0]!.recipients[0]!.sizes)).toBe("M: 2, L: 1");
    expect(rows[0]!.recipients[0]!.qty).toBe(3);
  });

  it("counts a free gift and says how many are free", () => {
    const rows = dayProducts(
      [
        order("a", [
          { menuItemId: "brownie", name: "Brownie", qty: 3 },
          { menuItemId: "brownie", name: "Brownie (free gift)", qty: 1, isGift: true },
        ]),
      ],
      products,
    );
    expect(rows[0]).toMatchObject({ qty: 4, free: 1 });
    expect(rows[0]!.recipients[0]).toMatchObject({ qty: 4, free: 1 });
  });

  it("lists pickups first, then deliveries by area, first come first in each", () => {
    const line = [{ menuItemId: "brownie", name: "Brownie", qty: 1 }];
    const rows = dayProducts(
      [
        order("d-none", line, { fulfilmentType: "DELIVERY", createdAt: "2026-12-04T01:00:00Z" }),
        order("d-yel", line, { fulfilmentType: "DELIVERY", deliveryLocality: "Yelahanka", createdAt: "2026-12-04T02:00:00Z" }),
        order("d-heb-late", line, { fulfilmentType: "DELIVERY", deliveryLocality: "Hebbal", createdAt: "2026-12-04T05:00:00Z" }),
        order("d-heb", line, { fulfilmentType: "DELIVERY", deliveryLocality: "hebbal", createdAt: "2026-12-04T03:00:00Z" }),
        order("p-late", line, { createdAt: "2026-12-04T06:00:00Z" }),
        order("p", line, { createdAt: "2026-12-04T04:00:00Z" }),
      ],
      products,
    );
    expect(rows[0]!.recipients.map((r) => r.order.label)).toEqual([
      "p",
      "p-late",
      "d-heb",
      "d-heb-late",
      "d-yel",
      "d-none",
    ]);
  });
});
