import { NextRequest, NextResponse } from "next/server";

import { DropApiError, dropErrorResponse, notFound, withVendorCookie } from "@/lib/drops-api";
import { istDayKey } from "@/lib/expense";
import { expenseCreateSchema } from "@/lib/expense-schema";
import {
  ExpenseRuleError,
  createExpense,
  listExpensesForDrop,
  listExpensesInRange,
  vendorCostMethod,
} from "@/lib/expense-server";
import { prisma } from "@/lib/prisma";
import { resolveProfitPeriod } from "@/lib/profit";
import { requireVendorRole } from "@/lib/rbac";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Recording what a seller spent is not a sale, an order or AI spend: no requireActiveBilling.

function asApiError(e: unknown): unknown {
  return e instanceof ExpenseRuleError ? new DropApiError(e.status, { error: e.code }) : e;
}

/**
 * GET /api/expenses?period=<this-month|last-month|YYYY-MM|all> or ?dropId=<id>
 * (MANAGER). Rows that count in the period, newest first; a repeating row is one
 * entry. A drop that is not this vendor's is a 404.
 */
export async function GET(req: NextRequest) {
  try {
    const ctx = await requireVendorRole("MANAGER", undefined, req);
    const params = req.nextUrl.searchParams;
    const dropId = params.get("dropId");
    if (dropId) {
      const rows = await listExpensesForDrop(prisma, ctx.vendor.id, dropId);
      if (!rows) throw notFound();
      return withVendorCookie(NextResponse.json({ data: rows }), ctx.setVendorCookie);
    }
    const period = resolveProfitPeriod(params.get("period"), istDayKey());
    const rows = await listExpensesInRange(prisma, ctx.vendor.id, period.fromDay, period.toDay);
    return withVendorCookie(NextResponse.json({ data: rows }), ctx.setVendorCookie);
  } catch (err) {
    return dropErrorResponse(asApiError(err), "api/expenses GET");
  }
}

/** POST /api/expenses (MANAGER). Rules in lib/expense.ts and lib/expense-server.ts. */
export async function POST(req: NextRequest) {
  try {
    const ctx = await requireVendorRole("MANAGER", undefined, req);
    const body = expenseCreateSchema.parse(await req.json());
    const method = await vendorCostMethod(prisma, ctx.vendor);
    const created = await createExpense(prisma, {
      vendorId: ctx.vendor.id,
      userId: ctx.user.id ?? null,
      method,
      today: istDayKey(),
      body,
    });
    return withVendorCookie(NextResponse.json({ data: created }, { status: 201 }), ctx.setVendorCookie);
  } catch (err) {
    return dropErrorResponse(asApiError(err), "api/expenses POST");
  }
}
