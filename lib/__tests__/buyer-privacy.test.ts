import { describe, expect, it } from "vitest";

import { BUYER_PRIVACY_HREF, buyerDetailsNotice } from "@/lib/buyer-privacy";

describe("buyerDetailsNotice", () => {
  it("names the store and what it gets for a pickup", () => {
    expect(buyerDetailsNotice("Sam Store", false)).toBe(
      "Sam Store gets your name and phone number to prepare this order and contact you about it.",
    );
  });

  it("adds the address only for a delivery", () => {
    expect(buyerDetailsNotice("Sam Store", true)).toBe(
      "Sam Store gets your name, phone number and address to prepare this order and contact you about it.",
    );
  });

  it("falls back to 'The store' when the name is missing or blank", () => {
    expect(buyerDetailsNotice(undefined, false)).toMatch(/^The store gets your name/);
    expect(buyerDetailsNotice("   ", true)).toMatch(/^The store gets your name, phone number and address/);
  });
});

describe("BUYER_PRIVACY_HREF", () => {
  it("points at the buyers' section of the Privacy Policy", () => {
    expect(BUYER_PRIVACY_HREF).toBe("/legal/privacy#buyers");
  });
});
