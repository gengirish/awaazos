import { describe, expect, it } from "vitest";

import {
  adminSearchQuerySchema,
  adminSearchResponseSchema,
  adminSearchResultSchema,
  billQueryOf,
} from "@/lib/admin-search";

const store = { id: "v1", name: "Kaara", slug: "kaara", isDemo: false, href: "/admin/vendors?q=kaara" };
const order = {
  billNumber: "AWZ-20261204-0001",
  storeName: "Kaara",
  storeSlug: "kaara",
  totalPaise: 64900,
  paymentStatus: "PAID",
  placedAt: "2026-12-04T10:00:00.000Z",
  href: "/admin/vendors?q=kaara",
};

describe("adminSearchQuerySchema", () => {
  it("trims", () => {
    expect(adminSearchQuerySchema.parse({ q: "  kaara  " }).q).toBe("kaara");
  });
  it("rejects under 2 and over 80 characters", () => {
    expect(adminSearchQuerySchema.safeParse({ q: "a" }).success).toBe(false);
    expect(adminSearchQuerySchema.safeParse({ q: " a " }).success).toBe(false);
    expect(adminSearchQuerySchema.safeParse({ q: "a".repeat(81) }).success).toBe(false);
    expect(adminSearchQuerySchema.safeParse({ q: "a".repeat(80) }).success).toBe(true);
  });
});

describe("billQueryOf", () => {
  it("accepts a full bill and a prefix", () => {
    expect(billQueryOf("AWZ-20261204-0001")).toBe("AWZ-20261204-0001");
    expect(billQueryOf("AWZ-20261204")).toBe("AWZ-20261204");
  });
  it("uppercases", () => {
    expect(billQueryOf("awz-20261204-00")).toBe("AWZ-20261204-00");
  });
  it("is null for anything else", () => {
    expect(billQueryOf("AWZ-")).toBeNull();
    expect(billQueryOf("AWZ-202")).toBeNull();
    expect(billQueryOf("AWZ-ABC")).toBeNull();
    expect(billQueryOf("AWZ-K7X9QM")).toBeNull();
    expect(billQueryOf("kaara")).toBeNull();
    expect(billQueryOf("samosa corner")).toBeNull();
  });
});

describe("adminSearchResultSchema", () => {
  it("accepts a valid result", () => {
    expect(adminSearchResponseSchema.safeParse({ data: { stores: [store], orders: [order] } }).success).toBe(true);
  });
  it("rejects a float total", () => {
    expect(adminSearchResultSchema.safeParse({ stores: [], orders: [{ ...order, totalPaise: 10.5 }] }).success).toBe(false);
  });
  it("rejects any extra contact key", () => {
    expect(adminSearchResultSchema.safeParse({ stores: [{ ...store, email: "a@b.in" }], orders: [] }).success).toBe(false);
    expect(adminSearchResultSchema.safeParse({ stores: [], orders: [{ ...order, phone: "+919876543210" }] }).success).toBe(false);
  });
  it("rejects more than 5 stores or 10 orders", () => {
    expect(adminSearchResultSchema.safeParse({ stores: Array(6).fill(store), orders: [] }).success).toBe(false);
    expect(adminSearchResultSchema.safeParse({ stores: [], orders: Array(11).fill(order) }).success).toBe(false);
  });
});
