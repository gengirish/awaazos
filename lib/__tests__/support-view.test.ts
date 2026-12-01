import { describe, expect, it } from "vitest";

import {
  paymentClaimWaiting,
  supportOrderEvents,
  supportOrderKind,
  supportViewHref,
  type SupportOrderTimes,
} from "@/lib/support-view";
import {
  SUPPORT_ORDER_DETAIL_SELECT,
  SUPPORT_ORDER_LIST_SELECT,
  SUPPORT_STORE_SELECT,
} from "@/lib/support-view-selects";

/**
 * Rule 1 of lib/support-view.ts: no buyer PII and no cost price in what the
 * support view selects. Walks every nested select so a later field can't leak
 * quietly (docs/SUPPORT_VIEW_PLAN.md, Tests).
 */
const DENY = new Set([
  "customerPhone",
  "customerName",
  "customer",
  "customerId",
  "deliveryAddress",
  "deliveryLocality",
  "deliveryLandmark",
  "deliveryPincode",
  "upiRef",
  "notes",
  "paymentProofUrl",
  "costInPaise",
  "email",
  "phone",
  "voiceTranscript",
  "orderToken",
  "riderToken",
  "receipt",
  "feedback",
  "whatsappNumber",
]);

function keysDeep(select: Record<string, unknown>, path = ""): string[] {
  return Object.entries(select).flatMap(([key, value]) => {
    const here = path ? `${path}.${key}` : key;
    if (value && typeof value === "object" && "select" in value) {
      return [here, ...keysDeep((value as { select: Record<string, unknown> }).select, here)];
    }
    return [here];
  });
}

describe("support view selects", () => {
  const selects = {
    SUPPORT_ORDER_LIST_SELECT,
    SUPPORT_ORDER_DETAIL_SELECT,
    SUPPORT_STORE_SELECT,
  } as Record<string, Record<string, unknown>>;

  it.each(Object.keys(selects))("%s has no buyer-PII or cost key at any depth", (name) => {
    const leaked = keysDeep(selects[name]!).filter((k) => DENY.has(k.split(".").at(-1)!));
    expect(leaked).toEqual([]);
  });

  it("the walk reaches nested selects (the order lines)", () => {
    expect(keysDeep(SUPPORT_ORDER_DETAIL_SELECT as Record<string, unknown>)).toContain("orderItems.name");
  });
});

function times(over: Partial<SupportOrderTimes> = {}): SupportOrderTimes {
  return {
    createdAt: new Date("2026-12-01T05:00:00Z"),
    paidAt: null,
    paymentClaimedAt: null,
    paymentRejectedAt: null,
    readyAt: null,
    outForDeliveryAt: null,
    deliveredAt: null,
    buyerReceivedAt: null,
    cancelledAt: null,
    fulfilmentStatus: null,
    fulfilmentType: null,
    ...over,
  };
}

describe("supportOrderKind", () => {
  it("names the kind in the seller's words", () => {
    expect(supportOrderKind({ source: "VOICE", dropId: null })).toBe("Counter sale");
    expect(supportOrderKind({ source: "MANUAL", dropId: null })).toBe("Counter sale");
    expect(supportOrderKind({ source: "STOREFRONT", dropId: null })).toBe("Menu order");
    expect(supportOrderKind({ source: "STOREFRONT", dropId: "d1" })).toBe("Pre-order");
  });
});

describe("supportOrderEvents", () => {
  it("lists only the stamps that are set, oldest first", () => {
    const events = supportOrderEvents(
      times({
        paidAt: new Date("2026-12-01T07:00:00Z"),
        paymentClaimedAt: new Date("2026-12-01T06:00:00Z"),
        deliveredAt: new Date("2026-12-01T08:00:00Z"),
        fulfilmentType: "PICKUP",
      }),
    );
    expect(events.map((e) => e.label)).toEqual(["Placed", "Buyer said paid", "Marked paid", "Picked up"]);
  });

  it("says Handed over for a delivery", () => {
    const events = supportOrderEvents(times({ deliveredAt: new Date("2026-12-01T08:00:00Z"), fulfilmentType: "DELIVERY" }));
    expect(events.at(-1)?.label).toBe("Handed over");
  });
});

describe("paymentClaimWaiting", () => {
  const claimed = new Date("2026-12-01T06:00:00Z");
  it("is a claim the seller hasn't answered", () => {
    expect(paymentClaimWaiting({ paymentStatus: "PENDING", paymentClaimedAt: claimed, paymentRejectedAt: null })).toBe(true);
  });
  it("is not waiting once paid, or with no claim", () => {
    expect(paymentClaimWaiting({ paymentStatus: "PAID", paymentClaimedAt: claimed, paymentRejectedAt: null })).toBe(false);
    expect(paymentClaimWaiting({ paymentStatus: "PENDING", paymentClaimedAt: null, paymentRejectedAt: null })).toBe(false);
  });
  it("waits again when a new claim comes after a rejection, not before", () => {
    const rejected = new Date("2026-12-01T06:30:00Z");
    expect(paymentClaimWaiting({ paymentStatus: "PENDING", paymentClaimedAt: claimed, paymentRejectedAt: rejected })).toBe(false);
    const again = new Date("2026-12-01T07:00:00Z");
    expect(paymentClaimWaiting({ paymentStatus: "PENDING", paymentClaimedAt: again, paymentRejectedAt: rejected })).toBe(true);
  });
});

describe("supportViewHref", () => {
  it("drops empty params and encodes the rest", () => {
    expect(supportViewHref("v1")).toBe("/admin/vendors/v1/support");
    expect(supportViewHref("v1", { bill: "AWZ-20261201-0001", from: "" })).toBe(
      "/admin/vendors/v1/support?bill=AWZ-20261201-0001",
    );
    expect(supportViewHref("v1", { paymentStatus: "PAID", page: 2 })).toBe(
      "/admin/vendors/v1/support?paymentStatus=PAID&page=2",
    );
  });
});
