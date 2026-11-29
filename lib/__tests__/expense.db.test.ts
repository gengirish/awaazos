/**
 * Expenses DB integration test (rules in lib/expense.ts, helpers in
 * lib/expense-server.ts) — runs only with DROPS_DB_TEST=1 against a THROWAWAY
 * Postgres (never production). Same setup as lib/__tests__/stock-purchase.db.test.ts:
 *
 *   DROPS_DB_TEST=1 AUTH_SECRET=dev-secret DATABASE_URL=postgresql://ci:ci@localhost:5434/awaazos?schema=public \
 *     npx vitest run lib/__tests__/expense.db.test.ts
 */
import { randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ENABLED = process.env.DROPS_DB_TEST === "1";

type ServerModule = typeof import("@/lib/expense-server");
type PrismaModule = typeof import("@/lib/prisma");

const TODAY = "2026-11-25";

describe.skipIf(!ENABLED)("expenses — DB integration", () => {
  let es: ServerModule;
  let prisma: PrismaModule["prisma"];
  const vendorIds: string[] = [];

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("expense.db.test refuses to run against a non-local DATABASE_URL");
    }
    es = await import("@/lib/expense-server");
    ({ prisma } = await import("@/lib/prisma"));
  });

  afterAll(async () => {
    if (!prisma) return;
    if (vendorIds.length) await prisma.vendor.deleteMany({ where: { id: { in: vendorIds } } });
    await prisma.$disconnect();
  });

  async function seedVendor(stallType: "CLOTHING" | "HOME_BAKERY" = "HOME_BAKERY") {
    const tag = randomBytes(5).toString("hex");
    const vendor = await prisma.vendor.create({
      data: {
        slug: `expense-test-${tag}`,
        name: `Expense Test ${tag}`,
        ownerName: "Test Owner",
        plan: "PRO",
        stallType,
      },
    });
    vendorIds.push(vendor.id);
    return vendor;
  }

  async function seedDrop(vendorId: string) {
    return prisma.drop.create({
      data: {
        vendorId,
        title: "Sunday biryani",
        date: new Date("2026-11-22T00:00:00.000Z"),
        fulfilmentStartsAt: new Date("2026-11-22T05:00:00.000Z"),
        fulfilmentEndsAt: new Date("2026-11-22T08:00:00.000Z"),
        closesAt: new Date("2026-11-21T14:00:00.000Z"),
        status: "CLOSED",
      },
    });
  }

  const base = { amountInRupees: 250, category: "packaging" as const, spentOn: "2026-11-20" };
  const create = (vendorId: string, body: Parameters<ServerModule["createExpense"]>[1]["body"], method: "ITEM_COST" | "SPEND" = "SPEND") =>
    es.createExpense(prisma, { vendorId, userId: "user-1", method, today: TODAY, body });

  async function code(p: Promise<unknown>): Promise<string> {
    try {
      await p;
    } catch (e) {
      if (e instanceof es.ExpenseRuleError) return `${e.status}:${e.code}`;
      throw e;
    }
    return "ok";
  }

  it("creates a row in paise and returns the DTO", async () => {
    const v = await seedVendor();
    const dto = await create(v.id, { ...base, note: "boxes" });
    expect(dto).toMatchObject({
      amountPaise: 25_000,
      category: "packaging",
      spentOn: "2026-11-20",
      note: "boxes",
      dropId: null,
      repeatsMonthly: false,
      endedOn: null,
    });
    const row = await prisma.expense.findUniqueOrThrow({ where: { id: dto.id } });
    expect(row.vendorId).toBe(v.id);
    expect(row.createdByUserId).toBe("user-1");
  });

  it("refuses a future day, a day before records, and a repeating row linked to a drop", async () => {
    const v = await seedVendor();
    const drop = await seedDrop(v.id);
    expect(await code(create(v.id, { ...base, spentOn: "2026-11-26" }))).toBe("400:future_day");
    expect(await code(create(v.id, { ...base, spentOn: TODAY }))).toBe("ok");
    expect(await code(create(v.id, { ...base, spentOn: "2019-12-31" }))).toBe("400:before_records");
    expect(await code(create(v.id, { ...base, repeatsMonthly: true, dropId: drop.id }))).toBe("400:repeat_with_drop");
  });

  it("links to this vendor's drop only; another vendor's drop is drop_not_found", async () => {
    const a = await seedVendor();
    const b = await seedVendor();
    const dropA = await seedDrop(a.id);
    const dto = await create(a.id, { ...base, dropId: dropA.id });
    expect(dto.dropId).toBe(dropA.id);
    expect(await code(create(b.id, { ...base, dropId: dropA.id }))).toBe("400:drop_not_found");
    expect(await code(create(b.id, { ...base, dropId: "nope" }))).toBe("400:drop_not_found");
  });

  it("stock is refused under ITEM_COST for a new row, allowed under SPEND", async () => {
    const v = await seedVendor("CLOTHING");
    const stock = { ...base, category: "stock" as const };
    expect(await code(create(v.id, stock, "ITEM_COST"))).toBe("400:stock_counted_by_item_cost");
    expect(await code(create(v.id, stock, "SPEND"))).toBe("ok");
  });

  it("vendorCostMethod resolves AUTO by store kind and honours the setting", async () => {
    const goods = await seedVendor("CLOTHING");
    const food = await seedVendor("HOME_BAKERY");
    await prisma.vendorSettings.upsert({ where: { vendorId: goods.id }, create: { vendorId: goods.id }, update: {} });
    await prisma.vendorSettings.upsert({ where: { vendorId: food.id }, create: { vendorId: food.id }, update: {} });
    expect(await es.vendorCostMethod(prisma, goods)).toBe("ITEM_COST");
    expect(await es.vendorCostMethod(prisma, food)).toBe("SPEND");
    await prisma.vendorSettings.update({ where: { vendorId: food.id }, data: { costMethod: "ITEM_COST" } });
    expect(await es.vendorCostMethod(prisma, food)).toBe("ITEM_COST");
  });

  it("caps a vendor at MAX_EXPENSES_PER_VENDOR rows", async () => {
    const v = await seedVendor();
    await prisma.expense.createMany({
      data: Array.from({ length: es.MAX_EXPENSES_PER_VENDOR }, () => ({
        vendorId: v.id,
        amountPaise: 100,
        category: "other",
        spentOn: new Date("2026-11-01T00:00:00.000Z"),
      })),
    });
    expect(await code(create(v.id, base))).toBe("409:expense_limit_reached");
    // Another vendor is unaffected.
    const other = await seedVendor();
    expect(await code(create(other.id, base))).toBe("ok");
  });

  it("update: partial change keeps the rest; amount and note change; blank note clears", async () => {
    const v = await seedVendor();
    const dto = await create(v.id, { ...base, note: "boxes" });
    const up = await es.updateExpense(prisma, {
      vendorId: v.id,
      id: dto.id,
      method: "SPEND",
      today: TODAY,
      body: { amountInRupees: 300.5 },
    });
    expect(up).toMatchObject({ amountPaise: 30_050, note: "boxes", category: "packaging", spentOn: "2026-11-20" });
    const cleared = await es.updateExpense(prisma, {
      vendorId: v.id,
      id: dto.id,
      method: "SPEND",
      today: TODAY,
      body: { note: null },
    });
    expect(cleared.note).toBeNull();
  });

  it("update: stop and resume a repeating row with endedOn", async () => {
    const v = await seedVendor();
    const dto = await create(v.id, { ...base, category: "rent" as const, spentOn: "2026-08-05", repeatsMonthly: true });
    const patch = (body: Parameters<ServerModule["updateExpense"]>[1]["body"]) =>
      es.updateExpense(prisma, { vendorId: v.id, id: dto.id, method: "SPEND", today: TODAY, body });
    expect((await patch({ endedOn: "2026-10-31" })).endedOn).toBe("2026-10-31");
    expect(await code(patch({ endedOn: "2026-07-31" }))).toBe("400:ended_before_start");
    expect((await patch({ endedOn: null })).endedOn).toBeNull();
    // Turning repeating off drops any end.
    await patch({ endedOn: "2026-10-31" });
    const off = await patch({ repeatsMonthly: false });
    expect(off).toMatchObject({ repeatsMonthly: false, endedOn: null });
  });

  it("update: linking a repeating row to a drop, or repeating a linked row, is refused", async () => {
    const v = await seedVendor();
    const drop = await seedDrop(v.id);
    const rent = await create(v.id, { ...base, repeatsMonthly: true });
    const linked = await create(v.id, { ...base, dropId: drop.id });
    const up = (id: string, body: Parameters<ServerModule["updateExpense"]>[1]["body"]) =>
      es.updateExpense(prisma, { vendorId: v.id, id, method: "SPEND", today: TODAY, body });
    expect(await code(up(rent.id, { dropId: drop.id }))).toBe("400:repeat_with_drop");
    expect(await code(up(linked.id, { repeatsMonthly: true }))).toBe("400:repeat_with_drop");
    expect(await code(up(linked.id, { dropId: null, repeatsMonthly: true }))).toBe("ok");
  });

  it("update: moving a row into stock under ITEM_COST is refused; an old stock row stays editable", async () => {
    const v = await seedVendor("CLOTHING");
    const oldStock = await create(v.id, { ...base, category: "stock" as const }, "SPEND");
    const gas = await create(v.id, { ...base, category: "gas_power" as const }, "SPEND");
    const up = (id: string, body: Parameters<ServerModule["updateExpense"]>[1]["body"]) =>
      es.updateExpense(prisma, { vendorId: v.id, id, method: "ITEM_COST", today: TODAY, body });
    expect(await code(up(oldStock.id, { amountInRupees: 999 }))).toBe("ok");
    expect(await code(up(gas.id, { category: "stock" as const }))).toBe("400:stock_counted_by_item_cost");
    expect(await code(up(oldStock.id, { category: "packaging" }))).toBe("ok");
  });

  it("update and delete are scoped to the vendor: another vendor's id is a 404 and the row survives", async () => {
    const a = await seedVendor();
    const b = await seedVendor();
    const dto = await create(a.id, base);
    expect(
      await code(es.updateExpense(prisma, { vendorId: b.id, id: dto.id, method: "SPEND", today: TODAY, body: { amountInRupees: 1 } })),
    ).toBe("404:Not found");
    expect(await code(es.deleteExpense(prisma, b.id, dto.id))).toBe("404:Not found");
    expect(await prisma.expense.findUnique({ where: { id: dto.id } })).toMatchObject({ amountPaise: 25_000 });
    expect(await code(es.deleteExpense(prisma, a.id, dto.id))).toBe("ok");
    expect(await code(es.deleteExpense(prisma, a.id, dto.id))).toBe("404:Not found");
  });

  it("lists by period: one-offs inside, repeating rows live in it; a repeating row is one entry", async () => {
    const v = await seedVendor();
    const inNov = await create(v.id, { ...base, spentOn: "2026-11-10" });
    await create(v.id, { ...base, spentOn: "2026-10-31" });
    const rent = await create(v.id, { ...base, category: "rent" as const, spentOn: "2026-08-05", repeatsMonthly: true });
    const stopped = await create(v.id, { ...base, category: "staff" as const, spentOn: "2026-08-05", repeatsMonthly: true });
    await es.updateExpense(prisma, {
      vendorId: v.id,
      id: stopped.id,
      method: "SPEND",
      today: TODAY,
      body: { endedOn: "2026-09-30" },
    });

    const nov = await es.listExpensesInRange(prisma, v.id, "2026-11-01", "2026-11-25");
    expect(nov.map((r) => r.id).sort()).toEqual([inNov.id, rent.id].sort());

    const occ = await es.loadExpenseOccurrences(prisma, v.id, "2026-08-01", "2026-11-25");
    expect(occ.filter((o) => o.expenseId === rent.id).map((o) => o.day)).toEqual([
      "2026-08-05",
      "2026-09-05",
      "2026-10-05",
      "2026-11-05",
    ]);
    expect(occ.filter((o) => o.expenseId === stopped.id).map((o) => o.day)).toEqual(["2026-08-05", "2026-09-05"]);

    expect(await es.listExpensesInRange(prisma, v.id, "2026-01-01", "2026-01-31")).toEqual([]);
  });

  it("never lists another vendor's rows", async () => {
    const a = await seedVendor();
    const b = await seedVendor();
    await create(a.id, base);
    expect(await es.listExpensesInRange(prisma, b.id, "2026-11-01", "2026-11-30")).toEqual([]);
  });

  it("listExpensesForDrop: this vendor's drop rows; null for someone else's drop", async () => {
    const a = await seedVendor();
    const b = await seedVendor();
    const drop = await seedDrop(a.id);
    const linked = await create(a.id, { ...base, dropId: drop.id });
    await create(a.id, base);
    const rows = await es.listExpensesForDrop(prisma, a.id, drop.id);
    expect(rows?.map((r) => r.id)).toEqual([linked.id]);
    expect(await es.listExpensesForDrop(prisma, b.id, drop.id)).toBeNull();
  });

  it("deleting a drop keeps its expenses, unlinked (SetNull)", async () => {
    const v = await seedVendor();
    const drop = await seedDrop(v.id);
    const dto = await create(v.id, { ...base, dropId: drop.id });
    await prisma.drop.delete({ where: { id: drop.id } });
    const row = await prisma.expense.findUniqueOrThrow({ where: { id: dto.id } });
    expect(row.dropId).toBeNull();
  });

  it("deleting a vendor deletes its expenses", async () => {
    const v = await seedVendor();
    const dto = await create(v.id, base);
    await prisma.vendor.delete({ where: { id: v.id } });
    expect(await prisma.expense.findUnique({ where: { id: dto.id } })).toBeNull();
  });
});
