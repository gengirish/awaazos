import { describe, expect, it } from "vitest";

import { vocabularyForKind } from "@/lib/store-vocabulary";
import {
  dropItemSoldText,
  offerChannelText,
  offerStatusText,
  paymentClaimWaiting,
  supportOrderEvents,
  supportOrderKind,
  supportSettingsGroups,
  supportTab,
  supportTabLabel,
  supportViewHref,
  type SupportOrderTimes,
  type SupportSettingsInput,
} from "@/lib/support-view";
import {
  SUPPORT_DELETED_ITEM_SELECT,
  SUPPORT_DROP_SELECT,
  SUPPORT_MENU_ITEM_SELECT,
  SUPPORT_OFFER_SELECT,
  SUPPORT_ORDER_DETAIL_SELECT,
  SUPPORT_ORDER_LIST_SELECT,
  SUPPORT_SETTINGS_SELECT,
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
  // Settings tab (rule 6): yes / no or a count only, worked out in SQL.
  "upiId",
  "instagramHandle",
  "whatsappCommunityUrl",
  "deliveryRiders",
  "riderName",
]);
/** Any Razorpay credential, token or encrypted secret. */
const DENY_PATTERN = /^razorpay|Enc$/;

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
    SUPPORT_MENU_ITEM_SELECT,
    SUPPORT_DELETED_ITEM_SELECT,
    SUPPORT_OFFER_SELECT,
    SUPPORT_DROP_SELECT,
    SUPPORT_SETTINGS_SELECT,
  } as Record<string, Record<string, unknown>>;

  it.each(Object.keys(selects))("%s has no buyer-PII, cost or secret key at any depth", (name) => {
    const leaked = keysDeep(selects[name]!).filter((k) => {
      const leaf = k.split(".").at(-1)!;
      return DENY.has(leaf) || DENY_PATTERN.test(leaf);
    });
    expect(leaked).toEqual([]);
  });

  it("the walk reaches nested selects (order lines, sizes, pre-order items)", () => {
    expect(keysDeep(SUPPORT_ORDER_DETAIL_SELECT as Record<string, unknown>)).toContain("orderItems.name");
    expect(keysDeep(SUPPORT_MENU_ITEM_SELECT as Record<string, unknown>)).toContain("variants.label");
    expect(keysDeep(SUPPORT_DROP_SELECT as Record<string, unknown>)).toContain("items.menuItem.name");
  });

  it("the pattern catches every Razorpay secret column", () => {
    for (const k of ["razorpayKeyId", "razorpayKeySecretEnc", "razorpayAccessTokenEnc", "razorpayPublicToken"]) {
      expect(DENY_PATTERN.test(k), k).toBe(true);
    }
  });
});

describe("supportTab", () => {
  it("reads ?tab= and falls back to Orders", () => {
    expect(supportTab("menu", "")).toBe("menu");
    expect(supportTab("settings", "")).toBe("settings");
    expect(supportTab("", "")).toBe("orders");
    expect(supportTab("billing", "")).toBe("orders");
  });
  it("a bill always means Orders", () => {
    expect(supportTab("menu", "AWZ-20261201-0001")).toBe("orders");
  });
  it("names tabs in the seller's words", () => {
    expect(supportTabLabel("menu", vocabularyForKind("food"))).toBe("Menu");
    expect(supportTabLabel("menu", vocabularyForKind("goods"))).toBe("Products");
    expect(supportTabLabel("drops", vocabularyForKind("food"))).toBe("Pre-orders");
  });
});

describe("offer and pre-order wording", () => {
  const now = new Date("2026-12-01T06:00:00Z");
  const base = { isActive: true, startsAt: null, endsAt: null, discountType: "PERCENT" as const };

  it("says where an offer applies", () => {
    expect(offerChannelText({ onMenuOrders: true, onDrops: true, onPos: false, dropIds: [] })).toBe(
      "Menu orders, pre-orders",
    );
    expect(offerChannelText({ onMenuOrders: false, onDrops: true, onPos: true, dropIds: ["a", "b"] })).toBe(
      "Pre-orders (2 chosen), counter",
    );
    expect(offerChannelText({ onMenuOrders: false, onDrops: false, onPos: false, dropIds: [] })).toBe("Nowhere");
  });

  it("says Live exactly when offerIsLive does, else why not", () => {
    expect(offerStatusText(base, now)).toBe("Live");
    expect(offerStatusText({ ...base, isActive: false }, now)).toBe("Switched off");
    expect(offerStatusText({ ...base, startsAt: new Date("2026-12-02T06:00:00Z") }, now)).toMatch(/^Starts /);
    expect(offerStatusText({ ...base, endsAt: new Date("2026-11-30T06:00:00Z") }, now)).toMatch(/^Ended /);
    expect(offerStatusText({ ...base, discountType: "FIXED" as never }, now)).toMatch(/^Not in use/);
  });

  it("sold against the cap", () => {
    expect(dropItemSoldText(12, 20)).toBe("12 sold of 20");
    expect(dropItemSoldText(3, null)).toBe("3 sold, no cap");
  });
});

describe("supportSettingsGroups", () => {
  const flags: SupportSettingsInput["flags"] = {
    upiSet: true,
    razorpayKeys: false,
    razorpayConnected: false,
    razorpayNeedsReconnect: false,
    whatsappNumberSet: true,
    instagramSet: false,
    communityLinkSet: false,
    slotCount: 2,
    deliveryAreaCount: 0,
    riderCount: 1,
  };
  const settings: NonNullable<SupportSettingsInput["settings"]> = {
    publishStorefront: true,
    acceptMenuOrders: true,
    menuFulfilmentMode: "BOTH",
    menuDeliveryFeePaise: 4000,
    acceptPayOnDelivery: false,
    acceptWhatsappOrders: false,
    showWhatsappOnStore: false,
    theme: "green",
    tagline: null,
    taxEnabled: false,
    voiceLang: "hi-IN",
    receiptPaper: "MM58",
    autoPrintReceipt: false,
  };
  const rows = (input: SupportSettingsInput, kind: "food" | "goods" = "food") =>
    Object.fromEntries(supportSettingsGroups(input, vocabularyForKind(kind)).flatMap((g) => g.rows));

  it("states switches, counts and saved-or-not, never a value", () => {
    const r = rows({ settings, flags });
    expect(r["Store published"]).toBe("Yes");
    expect(r["Store colour"]).toBe("Green");
    expect(r["Order from menu"]).toBe("On");
    expect(r["Delivery fee"]).toBe("₹40.00");
    expect(r["Pickup and delivery times"]).toBe("2 weekly slots");
    expect(r["Delivery areas"]).toBe("None");
    expect(r["Riders saved"]).toBe("1 rider");
    expect(r["UPI ID saved"]).toBe("Yes");
    expect(r["WhatsApp number saved"]).toBe("Yes");
    expect(r["Razorpay"]).toBe("Not set up");
    expect(r["Receipt paper"]).toBe("58 mm roll");
  });

  it("uses the goods store's word for everyday orders, and no delivery fee for pickup only", () => {
    const r = rows({ settings: { ...settings, menuFulfilmentMode: "PICKUP" }, flags }, "goods");
    expect(r["Order any time"]).toBe("On");
    expect(r["Delivery fee"]).toBe("—");
  });

  it("tells Razorpay keys, a connection and one that needs reconnecting apart", () => {
    expect(rows({ settings, flags: { ...flags, razorpayKeys: true } })["Razorpay"]).toBe("Keys saved");
    expect(rows({ settings, flags: { ...flags, razorpayConnected: true } })["Razorpay"]).toBe("Connected");
    expect(
      rows({ settings, flags: { ...flags, razorpayConnected: true, razorpayNeedsReconnect: true } })["Razorpay"],
    ).toBe("Connected, needs reconnecting");
  });

  it("a store with no saved settings says so", () => {
    expect(supportSettingsGroups({ settings: null, flags }, vocabularyForKind("food"))).toEqual([
      { title: "Settings", rows: [["Saved settings", "None yet"]] },
    ]);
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
