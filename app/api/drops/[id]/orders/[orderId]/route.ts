import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { toBoardOrder } from "@/lib/drops-board-server";
import { bumpOrderSignal } from "@/lib/drops-signal";
import { RIDER_NAME_MAX } from "@/lib/delivery-riders";
import { prisma } from "@/lib/prisma";
import { AuthError, requireVendorRole, staffRoleAtLeast } from "@/lib/rbac";
import {
  ORDER_ACTIONS,
  OrderActionError,
  applyStorefrontOrderAction,
  storefrontOrderScope,
} from "@/lib/storefront-order-actions";
import { SELLER_CANCEL_REASON_CODES } from "@/lib/seller-cancel";
import { prepareOrderMoney } from "@/lib/storefront-order-refund";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// `riderName` goes with dispatch only: the saved rider it was sent to. `refund` goes
// with cancel only: "manual" is the seller's "Cancel anyway, I'll refund from Razorpay".
// `cancelReason` goes with cancel only: the seller's code, shown to the buyer (lib/seller-cancel.ts).
const bodySchema = z.object({
  action: z.enum(ORDER_ACTIONS),
  riderName: z.string().trim().max(RIDER_NAME_MAX).optional(),
  refund: z.enum(["razorpay", "manual"]).optional(),
  cancelReason: z.enum(SELLER_CANCEL_REASON_CODES).optional(),
});

function withVendorCookie(res: NextResponse, slug: string | null) {
  if (slug) {
    res.cookies.set("awz_vendor", slug, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    });
  }
  return res;
}

/**
 * PATCH /api/drops/[id]/orders/[orderId] — `{ action }`.
 *
 *   confirm    PLACED → CONFIRMED
 *   mark_paid  markOrderPaid (credits DailySummary once)
 *   cancel     cancelOrder (reverses revenue if it was paid); a Razorpay-paid order is
 *              refunded through Razorpay first, MANAGER only (lib/storefront-order-refund.ts)
 *   dispatch   delivery order handed to a rider: stamps outForDeliveryAt (+ `riderName`)
 *   deliver    PLACED|CONFIRMED → DELIVERED; unpaid CASH is marked paid in the same txn
 *   undeliver  DELIVERED → CONFIRMED (mistake fix; payment untouched)
 *   mark_unpaid  undo a manual "Payment received" (409 paid_online for Razorpay)
 *   uncancel   reopen a cancelled order if it still fits (409 sold_out / paid_online)
 *   refund_payment_issue / keep_payment_issue  answer a flagged payment, MANAGER only
 *   keep_order  answer the buyer's cancel request with "Keep order" (CASHIER; the other answer is cancel)
 *   refund_now  refund a cancelled order whose online refund was left to the seller, MANAGER only
 *
 * FROZEN / FULFILLED drops allow only payment and handover bookkeeping (no confirm, cancel, uncancel).
 * The action logic is shared with menu orders: lib/storefront-order-actions.ts.
 */
export async function PATCH(
  req: NextRequest,
  props: { params: Promise<{ id: string; orderId: string }> }
) {
  const params = await props.params;
  try {
    const ctx = await requireVendorRole("CASHIER", undefined, req);
    const { action, riderName, refund, cancelReason } = bodySchema.parse(await req.json());
    const vendorId = ctx.vendor.id;
    const dropId = params.id;
    const orderId = params.orderId;
    const scope = storefrontOrderScope({ orderId, vendorId, dropId });

    // Any refund happens first, outside the transaction; a refusal stops here.
    const money = await prepareOrderMoney({ scope, action, refund, canRefund: staffRoleAtLeast(ctx.staff.role, "MANAGER") });
    const updated = await prisma.$transaction(async (tx) => {
      const drop = await tx.drop.findFirst({ where: { id: dropId, vendorId }, select: { status: true } });
      if (!drop) throw new OrderActionError(404, "Not found");
      return applyStorefrontOrderAction(tx, {
        scope,
        action,
        riderName,
        dropStatus: drop.status,
        ...money,
        ...(action === "cancel" ? { cancelReason } : {}),
      });
    });

    // Let the vendor's other phones notice the change. Fire-and-forget.
    void bumpOrderSignal(ctx.vendor.id);

    const res = NextResponse.json({ data: toBoardOrder(updated) });
    return withVendorCookie(res, ctx.setVendorCookie);
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid input", issues: err.issues }, { status: 400 });
    }
    if (err instanceof SyntaxError) {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    if (err instanceof OrderActionError) {
      return NextResponse.json({ error: err.code, ...(err.reason ? { reason: err.reason } : {}) }, { status: err.status });
    }
    console.error("[api/drops/[id]/orders/[orderId] PATCH]", err instanceof Error ? err.message : "unknown error");
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
