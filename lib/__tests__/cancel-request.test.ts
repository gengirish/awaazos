import { describe, expect, it } from "vitest";

import { buyerCanRequestCancel, cancelRequestOpen, cancelRequestState, type CancelRequestFields } from "../cancel-request";

const NOW = new Date("2026-12-20T10:00:00Z");
const FUTURE = { closesAt: new Date("2026-12-21T10:00:00Z") };
const PAST = { closesAt: new Date("2026-12-19T10:00:00Z") };

function order(over: Partial<CancelRequestFields> = {}): CancelRequestFields {
  return {
    fulfilmentStatus: "PLACED",
    paymentStatus: "PENDING",
    upiRef: null,
    paymentClaimedAt: null,
    paymentIssue: null,
    cancelRequestedAt: null,
    cancelRequestKeptAt: null,
    ...over,
  };
}

describe("buyerCanRequestCancel", () => {
  it("is false while the buyer can still cancel directly", () => {
    expect(buyerCanRequestCancel(order(), null, true, NOW)).toBe(false);
    expect(buyerCanRequestCancel(order(), FUTURE, true, NOW)).toBe(false);
  });

  it("is true once the seller accepted", () => {
    expect(buyerCanRequestCancel(order({ fulfilmentStatus: "CONFIRMED" }), null, true, NOW)).toBe(true);
  });

  it("is true after the buyer claimed payment", () => {
    expect(buyerCanRequestCancel(order({ paymentClaimedAt: new Date(NOW) }), null, true, NOW)).toBe(true);
  });

  it("is true for a pre-order past its cut-off", () => {
    expect(buyerCanRequestCancel(order(), PAST, true, NOW)).toBe(true);
  });

  it("is false once asked, even if kept", () => {
    const asked = order({ fulfilmentStatus: "CONFIRMED", cancelRequestedAt: new Date(NOW) });
    expect(buyerCanRequestCancel(asked, null, true, NOW)).toBe(false);
    expect(buyerCanRequestCancel({ ...asked, cancelRequestKeptAt: new Date(NOW) }, null, true, NOW)).toBe(false);
  });

  it("is false when the order is not live", () => {
    expect(buyerCanRequestCancel(order({ fulfilmentStatus: "CONFIRMED" }), null, false, NOW)).toBe(false);
  });

  it("is false for cancelled and delivered orders", () => {
    expect(buyerCanRequestCancel(order({ fulfilmentStatus: "CANCELLED" }), null, true, NOW)).toBe(false);
    expect(buyerCanRequestCancel(order({ fulfilmentStatus: "DELIVERED" }), null, true, NOW)).toBe(false);
  });
});

describe("cancelRequestOpen", () => {
  const at = new Date(NOW);
  it("is open while asked, unanswered and live", () => {
    expect(cancelRequestOpen({ fulfilmentStatus: "CONFIRMED", cancelRequestedAt: at })).toBe(true);
    expect(cancelRequestOpen({ fulfilmentStatus: "PLACED", cancelRequestedAt: at.toISOString() })).toBe(true);
  });
  it("is closed when never asked, kept, cancelled or delivered", () => {
    expect(cancelRequestOpen({ fulfilmentStatus: "CONFIRMED" })).toBe(false);
    expect(cancelRequestOpen({ fulfilmentStatus: "CONFIRMED", cancelRequestedAt: at, cancelRequestKeptAt: at })).toBe(false);
    expect(cancelRequestOpen({ fulfilmentStatus: "CANCELLED", cancelRequestedAt: at })).toBe(false);
    expect(cancelRequestOpen({ fulfilmentStatus: "DELIVERED", cancelRequestedAt: at })).toBe(false);
  });
});

describe("cancelRequestState", () => {
  const at = new Date(NOW);
  it("says asked, kept, or nothing", () => {
    expect(cancelRequestState({ fulfilmentStatus: "CONFIRMED", cancelRequestedAt: at })).toBe("asked");
    expect(cancelRequestState({ fulfilmentStatus: "CONFIRMED", cancelRequestedAt: at, cancelRequestKeptAt: at })).toBe("kept");
    expect(cancelRequestState({ fulfilmentStatus: "CONFIRMED" })).toBeNull();
    expect(cancelRequestState({ fulfilmentStatus: "CANCELLED", cancelRequestedAt: at })).toBeNull();
  });
});
