import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `DELETE /api/me` with its database, Razorpay and Blob calls mocked: the
 * order of operations (cancel the plan, then delete, then remove files) and
 * that a failed cancel deletes nothing.
 */

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  staffFindMany: vi.fn(),
  staffGroupBy: vi.fn(),
  staffCount: vi.fn(),
  settingsFindMany: vi.fn(),
  vendorDeleteMany: vi.fn(),
  userDelete: vi.fn(),
  transaction: vi.fn(),
  fetchSubscription: vi.fn(),
  cancelSubscription: vi.fn(),
  blobList: vi.fn(),
  blobDel: vi.fn(),
  waitUntil: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  env: { BLOB_READ_WRITE_TOKEN: "public-token", PAYMENT_PROOF_BLOB_READ_WRITE_TOKEN: "private-token" },
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/auth", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/lib/razorpay", () => ({
  fetchSubscription: mocks.fetchSubscription,
  cancelSubscription: mocks.cancelSubscription,
}));
vi.mock("@vercel/blob", () => ({ list: mocks.blobList, del: mocks.blobDel }));
vi.mock("@vercel/functions", () => ({ waitUntil: mocks.waitUntil }));
vi.mock("@/lib/prisma", () => {
  const client = {
    staffMember: { findMany: mocks.staffFindMany, groupBy: mocks.staffGroupBy, count: mocks.staffCount },
    vendorSettings: { findMany: mocks.settingsFindMany },
    vendor: { deleteMany: mocks.vendorDeleteMany },
    user: { delete: mocks.userDelete },
    $transaction: mocks.transaction,
  };
  return { prisma: client };
});

import { DELETE } from "@/app/api/me/route";
import { deleteStoreFiles, storeBlobPrefixes, storesDeletedWithUser } from "@/lib/account-deletion-server";
import { prisma } from "@/lib/prisma";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireUser.mockResolvedValue({ user: { id: "u1" } });
  mocks.transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma));
  mocks.staffCount.mockResolvedValue(2);
  // u1 owns v1 alone and v2 together with someone else.
  mocks.staffFindMany.mockResolvedValue([
    { vendor: { id: "v1", name: "Sam Store" } },
    { vendor: { id: "v2", name: "Shared Store" } },
  ]);
  mocks.staffGroupBy.mockResolvedValue([{ vendorId: "v2" }]);
  mocks.settingsFindMany.mockResolvedValue([]);
  mocks.blobList.mockResolvedValue({ blobs: [], hasMore: false });
});

describe("storesDeletedWithUser", () => {
  it("lists only stores with no other active owner, the one on screen first", async () => {
    mocks.staffGroupBy.mockResolvedValue([]);
    const stores = await storesDeletedWithUser("u1", { firstVendorId: "v2" });
    expect(stores.map((s) => s.id)).toEqual(["v2", "v1"]);
  });

  it("returns nothing without an owner membership", async () => {
    mocks.staffFindMany.mockResolvedValue([]);
    expect(await storesDeletedWithUser("u1")).toEqual([]);
    expect(mocks.staffGroupBy).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/me", () => {
  it("deletes the sole-owner store and the user, then removes its files in the background", async () => {
    const res = await DELETE();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.deletedVendorIds).toEqual(["v1"]);
    expect(body.membershipsRemoved).toBe(2);
    expect(mocks.vendorDeleteMany).toHaveBeenCalledWith({ where: { id: { in: ["v1"] } } });
    expect(mocks.userDelete).toHaveBeenCalledWith({ where: { id: "u1" } });
    expect(mocks.fetchSubscription).not.toHaveBeenCalled();
    expect(mocks.waitUntil).toHaveBeenCalledTimes(1);
  });

  it("cancels a live plan now, before deleting", async () => {
    mocks.settingsFindMany.mockResolvedValue([{ vendorId: "v1", razorpaySubId: "sub_live1234", razorpaySubStatus: "active" }]);
    mocks.fetchSubscription.mockResolvedValue({ status: "active" });
    mocks.cancelSubscription.mockImplementation(async () => {
      expect(mocks.vendorDeleteMany).not.toHaveBeenCalled();
      return {};
    });
    const res = await DELETE();
    expect(res.status).toBe(200);
    expect(mocks.cancelSubscription).toHaveBeenCalledWith("sub_live1234", false);
    expect(mocks.vendorDeleteMany).toHaveBeenCalled();
  });

  it("leaves an already cancelled plan alone", async () => {
    mocks.settingsFindMany.mockResolvedValue([{ vendorId: "v1", razorpaySubId: "sub_old", razorpaySubStatus: "cancelled" }]);
    mocks.fetchSubscription.mockResolvedValue({ status: "cancelled" });
    expect((await DELETE()).status).toBe(200);
    expect(mocks.cancelSubscription).not.toHaveBeenCalled();
  });

  it("deletes nothing when the plan can't be cancelled", async () => {
    mocks.settingsFindMany.mockResolvedValue([{ vendorId: "v1", razorpaySubId: "sub_live1234", razorpaySubStatus: "active" }]);
    mocks.fetchSubscription.mockRejectedValue(new Error("razorpay down"));
    const res = await DELETE();
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "subscription_cancel_failed" });
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.userDelete).not.toHaveBeenCalled();
  });

  it("deletes only the login when every store has another owner", async () => {
    mocks.staffGroupBy.mockResolvedValue([{ vendorId: "v1" }, { vendorId: "v2" }]);
    const res = await DELETE();
    expect((await res.json()).deletedVendorIds).toEqual([]);
    expect(mocks.vendorDeleteMany).not.toHaveBeenCalled();
    expect(mocks.userDelete).toHaveBeenCalled();
    expect(mocks.waitUntil).not.toHaveBeenCalled();
  });

  it("answers 401 without a session", async () => {
    mocks.requireUser.mockRejectedValue(new Error("Unauthorized"));
    expect((await DELETE()).status).toBe(401);
  });
});

describe("deleteStoreFiles", () => {
  it("clears the store's public folders and its private payment screenshots, page by page", async () => {
    mocks.blobList.mockImplementation(async ({ prefix, cursor }: { prefix: string; cursor?: string }) => {
      if (prefix === "menu/v1/" && !cursor) return { blobs: [{ url: "https://b/menu/v1/a.jpg" }], hasMore: true, cursor: "c2" };
      if (prefix === "menu/v1/" && cursor === "c2") return { blobs: [{ url: "https://b/menu/v1/b.jpg" }], hasMore: false };
      if (prefix === "payment-proof/v1/") return { blobs: [{ url: "https://p/proof.jpg" }], hasMore: false };
      return { blobs: [], hasMore: false };
    });
    await deleteStoreFiles(["v1"]);

    const listed = mocks.blobList.mock.calls.map(([o]) => `${o.prefix}:${o.token}`);
    expect(listed).toContain("store/v1/:public-token");
    expect(listed).toContain("payment-proof/v1/:private-token");
    expect(mocks.blobDel).toHaveBeenCalledWith(["https://b/menu/v1/a.jpg"], { token: "public-token" });
    expect(mocks.blobDel).toHaveBeenCalledWith(["https://b/menu/v1/b.jpg"], { token: "public-token" });
    expect(mocks.blobDel).toHaveBeenCalledWith(["https://p/proof.jpg"], { token: "private-token" });
  });

  it("logs a Blob failure and carries on with the next folder", async () => {
    mocks.blobList.mockRejectedValueOnce(new Error("blob down"));
    await expect(deleteStoreFiles(["v1"])).resolves.toBeUndefined();
    expect(mocks.blobList).toHaveBeenCalledTimes(storeBlobPrefixes("v1").publicStore.length + 1);
  });
});
