import { describe, expect, it } from "vitest";

import {
  buyerCancelReasonLabel,
  buyerCanCancel,
  cancelledByBuyer,
  isBuyerCancelReason,
  normaliseCancelNote,
  type BuyerCancelFields,
} from "../buyer-cancel";

const open: BuyerCancelFields = {
  fulfilmentStatus: "PLACED",
  paymentStatus: "PENDING",
  upiRef: null,
  paymentClaimedAt: null,
  paymentIssue: null,
};
const NOW = new Date("2026-12-21T10:00:00.000Z");

describe("buyerCanCancel", () => {
  it("an untouched PLACED, pending order can be cancelled (menu order and open drop)", () => {
    expect(buyerCanCancel(open, null, NOW)).toBe(true);
    expect(buyerCanCancel(open, { closesAt: new Date(NOW.getTime() + 1) }, NOW)).toBe(true);
  });

  it.each(["CONFIRMED", "DELIVERED", "CANCELLED", null] as const)("not when fulfilment is %s", (s) => {
    expect(buyerCanCancel({ ...open, fulfilmentStatus: s }, null, NOW)).toBe(false);
  });

  it.each(["PAID", "REFUNDED"] as const)("not when payment is %s", (p) => {
    expect(buyerCanCancel({ ...open, paymentStatus: p }, null, NOW)).toBe(false);
  });

  it("not once the buyer said they paid, gave a UTR, or a payment issue is open", () => {
    expect(buyerCanCancel({ ...open, upiRef: "123456789012" }, null, NOW)).toBe(false);
    expect(buyerCanCancel({ ...open, paymentClaimedAt: NOW }, null, NOW)).toBe(false);
    expect(buyerCanCancel({ ...open, paymentIssue: "paid_after_cancel" }, null, NOW)).toBe(false);
  });

  it("a drop is cancellable only before its cut-off, not at it or after", () => {
    expect(buyerCanCancel(open, { closesAt: new Date(NOW.getTime() + 1000) }, NOW)).toBe(true);
    expect(buyerCanCancel(open, { closesAt: NOW }, NOW)).toBe(false);
    expect(buyerCanCancel(open, { closesAt: new Date(NOW.getTime() - 1000) }, NOW)).toBe(false);
  });
});

describe("normaliseCancelNote", () => {
  it("only 'other' keeps a note", () => {
    expect(normaliseCancelNote("mistake", "typed anyway")).toBeNull();
    expect(normaliseCancelNote("timing", "x")).toBeNull();
    expect(normaliseCancelNote("other", "  Plans changed  ")).toBe("Plans changed");
  });
  it("empty or missing becomes null", () => {
    expect(normaliseCancelNote("other", "   ")).toBeNull();
    expect(normaliseCancelNote("other", "")).toBeNull();
    expect(normaliseCancelNote("other", null)).toBeNull();
    expect(normaliseCancelNote("other", undefined)).toBeNull();
  });
});

describe("reason helpers", () => {
  it("buyerCancelReasonLabel reads leniently", () => {
    expect(buyerCancelReasonLabel("mistake")).toBe("Ordered by mistake");
    expect(buyerCancelReasonLabel("nope")).toBeNull();
    expect(buyerCancelReasonLabel(null)).toBeNull();
    expect(buyerCancelReasonLabel(undefined)).toBeNull();
  });
  it("isBuyerCancelReason accepts only known codes", () => {
    expect(isBuyerCancelReason("other")).toBe(true);
    expect(isBuyerCancelReason("payment_trouble")).toBe(true);
    expect(isBuyerCancelReason("nope")).toBe(false);
    expect(isBuyerCancelReason(5)).toBe(false);
    expect(isBuyerCancelReason(null)).toBe(false);
  });
  it("cancelledByBuyer needs CANCELLED and cancelledBy buyer", () => {
    expect(cancelledByBuyer({ fulfilmentStatus: "CANCELLED", cancelledBy: "buyer" })).toBe(true);
    expect(cancelledByBuyer({ fulfilmentStatus: "CANCELLED", cancelledBy: null })).toBe(false);
    expect(cancelledByBuyer({ fulfilmentStatus: "PLACED", cancelledBy: "buyer" })).toBe(false);
  });
});
