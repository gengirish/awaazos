/**
 * The buyer's "Ask the store to cancel" on their order page (rules in lib/cancel-request.ts).
 * Public: keyed on the order token, looked up with the slug's store behind the storefront
 * gate, like cancelOrderAsBuyer (lib/buyer-cancel-server.ts).
 */

import { buyerCanCancel, type BuyerCancelReason } from "@/lib/buyer-cancel";
import { buyerCanRequestCancel } from "@/lib/cancel-request";
import { notExpiredDemoWhere } from "@/lib/demo-guard";
import { orderDisplayState, requestCancelByBuyer } from "@/lib/drops";
import { prisma } from "@/lib/prisma";

export type CancelRequestResult =
  | { ok: true; vendorId: string; billNumber: string; dropId: string | null }
  | {
      ok: false;
      /** `can_cancel`: the buyer can still cancel it themselves (POST …/cancel). */
      error: "not_found" | "demo_store" | "already_requested" | "can_cancel" | "not_requestable";
    };

export async function requestCancelAsBuyer(
  args: { slug: string; orderToken: string; reason: BuyerCancelReason; note: string | null },
  now: Date = new Date(),
): Promise<CancelRequestResult> {
  return prisma.$transaction(async (tx) => {
    const o = await tx.transaction.findFirst({
      where: {
        orderToken: args.orderToken,
        source: "STOREFRONT",
        vendor: { slug: args.slug, isActive: true, settings: { is: { publishStorefront: true } }, ...notExpiredDemoWhere(now) },
      },
      select: {
        id: true,
        vendorId: true,
        dropId: true,
        billNumber: true,
        createdAt: true,
        fulfilmentStatus: true,
        paymentStatus: true,
        paymentMethod: true,
        upiRef: true,
        paymentClaimedAt: true,
        paymentIssue: true,
        buyerReceivedAt: true,
        cancelRequestedAt: true,
        cancelRequestKeptAt: true,
        drop: { select: { closesAt: true } },
        vendor: { select: { isDemo: true } },
      },
    });
    if (!o) return { ok: false, error: "not_found" } as const;
    if (o.vendor.isDemo) return { ok: false, error: "demo_store" } as const;
    if (o.cancelRequestedAt) return { ok: false, error: "already_requested" } as const;

    // Live: not lapsed (an unpaid UPI order past its hold), not handed over, not received.
    const state = orderDisplayState(o, now);
    const live = state !== "CANCELLED" && state !== "EXPIRED" && state !== "DELIVERED" && !o.buyerReceivedAt;
    if (!buyerCanRequestCancel(o, o.drop, live, now)) {
      return { ok: false, error: live && buyerCanCancel(o, o.drop, now) ? "can_cancel" : "not_requestable" } as const;
    }

    const done = await requestCancelByBuyer(tx, {
      vendorId: o.vendorId,
      transactionId: o.id,
      reason: args.reason,
      note: args.note,
      now,
    });
    // Lost a race: a second tap, or the seller cancelled or handed it over just now.
    if (!done) {
      const fresh = await tx.transaction.findFirst({
        where: { id: o.id, vendorId: o.vendorId },
        select: { cancelRequestedAt: true },
      });
      return { ok: false, error: fresh?.cancelRequestedAt ? "already_requested" : "not_requestable" } as const;
    }
    return { ok: true, vendorId: o.vendorId, billNumber: o.billNumber, dropId: o.dropId } as const;
  });
}
