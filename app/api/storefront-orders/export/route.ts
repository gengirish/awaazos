import { NextRequest, NextResponse } from "next/server";

import { istDayBounds, parseDispatchDay } from "@/lib/dispatch-day";
import { loadDispatchRange } from "@/lib/dispatch-day-server";
import { dropErrorResponse, withVendorCookie } from "@/lib/drops-api";
import { buildOrderExportCsv, ORDER_EXPORT_MAX_DAYS, orderExportFilename } from "@/lib/order-export";
import { requireVendorRole } from "@/lib/rbac";
import { storeVocabulary } from "@/lib/store-vocabulary";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const DAY_MS = 24 * 60 * 60 * 1000;

/** More orders than this in one file asks for fewer days rather than cutting rows off. */
const MAX_ORDERS = 3000;

/**
 * GET /api/storefront-orders/export?from=YYYY-MM-DD[&to=YYYY-MM-DD] — the
 * storefront orders handed over on those IST days (inclusive, at most 31) as a
 * CSV for Excel (rules in lib/order-export.ts). MANAGER: it is a file of
 * customers that leaves the device. On every plan, and a read, so no billing
 * gate: a locked store can still take its own orders out. Buyer phone is last
 * 4 only, no address; nothing about the orders is logged.
 */
export async function GET(req: NextRequest) {
  try {
    const ctx = await requireVendorRole("MANAGER", undefined, req);

    const sp = req.nextUrl.searchParams;
    const fromDay = parseDispatchDay(sp.get("from"));
    const toDay = sp.get("to") ? parseDispatchDay(sp.get("to")) : fromDay;
    if (!fromDay || !toDay) {
      return NextResponse.json({ error: "from (and optional to) must be YYYY-MM-DD", code: "invalid_range" }, { status: 400 });
    }
    const days = Math.round((istDayBounds(toDay).start.getTime() - istDayBounds(fromDay).start.getTime()) / DAY_MS) + 1;
    if (days < 1) {
      return NextResponse.json({ error: "to must not be before from", code: "invalid_range" }, { status: 400 });
    }
    if (days > ORDER_EXPORT_MAX_DAYS) {
      return NextResponse.json(
        { error: `Choose at most ${ORDER_EXPORT_MAX_DAYS} days`, code: "range_too_long" },
        { status: 400 },
      );
    }

    const data = await loadDispatchRange(ctx.vendor.id, fromDay, toDay, { maxOrders: MAX_ORDERS });
    if (data.truncated) {
      return NextResponse.json({ error: "Too many orders: choose fewer days", code: "too_many_orders" }, { status: 422 });
    }

    const csv = buildOrderExportCsv(data.orders, data.drops, storeVocabulary(ctx.vendor.stallType).catalogueOrder);
    const res = new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${orderExportFilename(ctx.vendor.slug, fromDay, toDay)}"`,
        "Cache-Control": "private, no-store",
      },
    });
    return withVendorCookie(res, ctx.setVendorCookie);
  } catch (err) {
    return dropErrorResponse(err, "api/storefront-orders/export GET");
  }
}
