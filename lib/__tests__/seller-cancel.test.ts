import { describe, expect, it } from "vitest";

import { buyerUpdateMessage } from "../drops-board";
import {
  SELLER_CANCEL_REASON_CODES,
  cancelledBySeller,
  sellerCancelBuyerLabel,
  sellerCancelReasonLabel,
  sellerCancelReasonsFor,
} from "../seller-cancel";

describe("sellerCancelReasonsFor (rule 3)", () => {
  const codes = (o: { fulfilmentType: string; paymentStatus: string }) => sellerCancelReasonsFor(o).map((r) => r.code);

  it("offers every reason on an unpaid delivery order", () => {
    expect(codes({ fulfilmentType: "DELIVERY", paymentStatus: "PENDING" })).toEqual([...SELLER_CANCEL_REASON_CODES]);
  });

  it("leaves out Can't deliver on a pickup and Not paid on a paid order", () => {
    expect(codes({ fulfilmentType: "PICKUP", paymentStatus: "PENDING" })).not.toContain("cant_deliver");
    const paid = codes({ fulfilmentType: "DELIVERY", paymentStatus: "PAID" });
    expect(paid).not.toContain("not_paid");
    expect(paid).toContain("cant_deliver");
  });
});

describe("labels", () => {
  it("gives the seller's and the buyer's words", () => {
    expect(sellerCancelReasonLabel("sold_out")).toBe("Sold out");
    expect(sellerCancelBuyerLabel("cant_deliver")).toBe("Can't deliver to your address");
    expect(sellerCancelBuyerLabel("buyer_asked")).toBe("As you asked");
  });

  it("says nothing for Other, a missing or an unknown code", () => {
    expect(sellerCancelBuyerLabel("other")).toBeNull();
    expect(sellerCancelReasonLabel("other")).toBe("Other");
    expect(sellerCancelBuyerLabel(null)).toBeNull();
    expect(sellerCancelReasonLabel("mistake")).toBeNull(); // a buyer code is not a seller reason
  });

  it("cancelledBySeller needs a cancelled order the seller cancelled", () => {
    expect(cancelledBySeller({ fulfilmentStatus: "CANCELLED", cancelledBy: "seller" })).toBe(true);
    expect(cancelledBySeller({ fulfilmentStatus: "CANCELLED", cancelledBy: null })).toBe(false);
    expect(cancelledBySeller({ fulfilmentStatus: "CANCELLED", cancelledBy: "buyer" })).toBe(false);
    expect(cancelledBySeller({ fulfilmentStatus: "CONFIRMED", cancelledBy: "seller" })).toBe(false);
  });
});

describe("buyerUpdateMessage on a cancelled order (rule 5)", () => {
  const order = {
    billNumber: "AWZ-1",
    customerName: "Priya Rao",
    fulfilmentType: "DELIVERY" as const,
    fulfilmentStatus: "CANCELLED" as const,
    outForDeliveryAt: null,
  };

  it("says the seller's reason and ends there", () => {
    expect(buyerUpdateMessage({ ...order, cancelledBy: "seller", cancelReason: "sold_out" }, "Sam", null)).toBe(
      "Hi Priya, your order AWZ-1 from Sam has been cancelled: sold out.",
    );
    expect(buyerUpdateMessage({ ...order, cancelledBy: "seller", cancelReason: "cant_deliver" }, "Sam", null)).toBe(
      "Hi Priya, your order AWZ-1 from Sam has been cancelled: can't deliver to your address.",
    );
  });

  it("stays open-ended with no reason, Other, or a buyer's reason", () => {
    const open = "Hi Priya, your order AWZ-1 from Sam has been cancelled: ";
    expect(buyerUpdateMessage({ ...order, cancelledBy: "seller", cancelReason: null }, "Sam", null)).toBe(open);
    expect(buyerUpdateMessage({ ...order, cancelledBy: "seller", cancelReason: "other" }, "Sam", null)).toBe(open);
    expect(buyerUpdateMessage({ ...order, cancelledBy: "buyer", cancelReason: "mistake" }, "Sam", null)).toBe(open);
  });
});
