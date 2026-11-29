import { NextRequest, NextResponse } from "next/server";

import { DropApiError, dropErrorResponse, withVendorCookie } from "@/lib/drops-api";
import { istDayKey } from "@/lib/expense";
import { expenseUpdateSchema } from "@/lib/expense-schema";
import { ExpenseRuleError, deleteExpense, updateExpense, vendorCostMethod } from "@/lib/expense-server";
import { prisma } from "@/lib/prisma";
import { requireVendorRole } from "@/lib/rbac";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function asApiError(e: unknown): unknown {
  return e instanceof ExpenseRuleError ? new DropApiError(e.status, { error: e.code }) : e;
}

/**
 * PATCH /api/expenses/[id] (MANAGER): any field; `endedOn` stops or resumes a
 * repeating cost. Compound `where`: another vendor's row is a 404.
 */
export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const ctx = await requireVendorRole("MANAGER", undefined, req);
    const body = expenseUpdateSchema.parse(await req.json());
    const method = await vendorCostMethod(prisma, ctx.vendor);
    const updated = await updateExpense(prisma, {
      vendorId: ctx.vendor.id,
      id: params.id,
      method,
      today: istDayKey(),
      body,
    });
    return withVendorCookie(NextResponse.json({ data: updated }), ctx.setVendorCookie);
  } catch (err) {
    return dropErrorResponse(asApiError(err), "api/expenses PATCH");
  }
}

/** DELETE /api/expenses/[id] (MANAGER). */
export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const ctx = await requireVendorRole("MANAGER", undefined, req);
    await deleteExpense(prisma, ctx.vendor.id, params.id);
    return withVendorCookie(NextResponse.json({ success: true }), ctx.setVendorCookie);
  } catch (err) {
    return dropErrorResponse(asApiError(err), "api/expenses DELETE");
  }
}
