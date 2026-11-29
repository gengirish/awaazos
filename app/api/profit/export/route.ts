import { NextRequest, NextResponse } from "next/server";

import { BRAND_NAME } from "@/lib/brand";
import { dropErrorResponse, withVendorCookie } from "@/lib/drops-api";
import { istDayKey } from "@/lib/expense";
import { prisma } from "@/lib/prisma";
import { buildProfitCsv } from "@/lib/profit-csv";
import { loadProfitPage } from "@/lib/profit-server";
import { resolveProfitPeriod } from "@/lib/profit";
import { requireVendorRole } from "@/lib/rbac";
import { storeKind } from "@/lib/store-vocabulary";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/profit/export?period=this-month|last-month|all|YYYY-MM — the Profit
 * tab as one CSV (MANAGER). A read: no billing gate, so a locked store can
 * still take its own numbers out. No buyer data in it (lib/profit-csv.ts).
 */
export async function GET(req: NextRequest) {
  try {
    const ctx = await requireVendorRole("MANAGER", undefined, req);
    const period = resolveProfitPeriod(req.nextUrl.searchParams.get("period"), istDayKey(new Date()));
    const kind = storeKind(ctx.vendor.stallType);
    const data = await loadProfitPage(prisma, ctx.vendor.id, kind, period, { withDaily: true });

    const csv = buildProfitCsv({
      storeName: ctx.vendor.name,
      kind,
      period,
      summary: data.summary,
      occurrences: data.occurrences,
      notes: new Map(data.expenses.map((e) => [e.id, e.note])),
      salesByDay: data.salesByDay,
      stockTable: data.stockTable,
      brandName: BRAND_NAME,
    });

    const res = new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="profit-${period.key}.csv"`,
        "Cache-Control": "private, no-store",
      },
    });
    return withVendorCookie(res, ctx.setVendorCookie);
  } catch (err) {
    return dropErrorResponse(err, "api/profit/export GET");
  }
}
