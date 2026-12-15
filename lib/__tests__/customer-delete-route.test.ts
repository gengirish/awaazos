import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * DELETE /api/s/customer/profile — a signed-in buyer deletes their own account.
 * The account only: orders keep their details (Transaction.customerId goes to
 * null through the database's ON DELETE SET NULL), so the route must never
 * touch transactions itself.
 */

const mocks = vi.hoisted(() => ({
  getCurrentCustomer: vi.fn(),
  limitCheck: vi.fn(),
  customerDeleteMany: vi.fn(),
  transactionUpdateMany: vi.fn(),
}));

vi.mock("@/lib/customer-auth", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/customer-auth")>();
  return { ...real, getCurrentCustomer: mocks.getCurrentCustomer };
});
vi.mock("@/lib/ratelimit", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/ratelimit")>();
  return { ...real, makeLimiter: () => ({ check: mocks.limitCheck }) };
});
vi.mock("@/lib/prisma", () => ({
  prisma: {
    customer: { deleteMany: mocks.customerDeleteMany, update: vi.fn() },
    transaction: { updateMany: mocks.transactionUpdateMany },
  },
}));

import { DELETE } from "@/app/api/s/customer/profile/route";

const req = () =>
  new Request("http://localhost/api/s/customer/profile", {
    method: "DELETE",
    headers: { "x-forwarded-for": "203.0.113.7" },
  });

const BUYER = {
  id: "cust_1",
  email: "buyer@example.com",
  name: "Ravi",
  phone: "+919812345670",
  savedAddress: null,
  savedLocality: null,
  savedLandmark: null,
  savedPincode: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.limitCheck.mockResolvedValue({ ok: true, remaining: 9, resetAt: Date.now() + 60_000 });
  mocks.customerDeleteMany.mockResolvedValue({ count: 1 });
});

describe("DELETE /api/s/customer/profile", () => {
  it("deletes the signed-in buyer's own account and clears the session cookie", async () => {
    mocks.getCurrentCustomer.mockResolvedValue(BUYER);
    const res = await DELETE(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(mocks.customerDeleteMany).toHaveBeenCalledWith({ where: { id: "cust_1" } });
    expect(res.headers.get("set-cookie") ?? "").toMatch(/awz_cust=;/);
  });

  it("leaves orders to the database: no transaction is changed by the route", async () => {
    mocks.getCurrentCustomer.mockResolvedValue(BUYER);
    await DELETE(req());
    expect(mocks.transactionUpdateMany).not.toHaveBeenCalled();
  });

  it("answers 401 and deletes nothing without a session", async () => {
    mocks.getCurrentCustomer.mockResolvedValue(null);
    const res = await DELETE(req());
    expect(res.status).toBe(401);
    expect(mocks.customerDeleteMany).not.toHaveBeenCalled();
  });

  it("is IP rate-limited before it reads the session", async () => {
    mocks.limitCheck.mockResolvedValue({ ok: false, remaining: 0, resetAt: Date.now() + 60_000 });
    const res = await DELETE(req());
    expect(res.status).toBe(429);
    expect(mocks.limitCheck).toHaveBeenCalledWith("203.0.113.7");
    expect(mocks.getCurrentCustomer).not.toHaveBeenCalled();
    expect(mocks.customerDeleteMany).not.toHaveBeenCalled();
  });

  it("succeeds when a second tap finds the account already gone", async () => {
    mocks.getCurrentCustomer.mockResolvedValue(BUYER);
    mocks.customerDeleteMany.mockResolvedValue({ count: 0 });
    expect((await DELETE(req())).status).toBe(200);
  });

  it("hides the real error and never logs buyer details", async () => {
    mocks.getCurrentCustomer.mockResolvedValue(BUYER);
    mocks.customerDeleteMany.mockRejectedValue(new Error("db down for buyer@example.com"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await DELETE(req());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Internal server error" });
    const logged = spy.mock.calls.flat().join(" ");
    expect(logged).not.toContain("buyer@example.com");
    expect(logged).not.toContain("9812345670");
    spy.mockRestore();
  });
});
