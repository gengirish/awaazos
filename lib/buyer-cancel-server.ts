/**
 * The buyer's "Cancel order" on their order page (rules in lib/buyer-cancel.ts).
 * Public: keyed on the order token, looked up with the slug's store behind the
 * storefront gate, like recordBuyerReceived (lib/rider-delivery.ts).
 */

import { buyerCanCancel, type BuyerCancelReason } from "@/lib/buyer-cancel";
import { cancelOrderByBuyer } from "@/lib/drops";
import { notExpiredDemoWhere } from "@/lib/demo-guard";
import { prisma } from "@/lib/prisma";

export type BuyerCancelResult =
  | { ok: true; vendorId: string; billNumber: string; dropId: string | null }
  | { ok: false; error: "not_found" | "demo_store" | "already_accepted" | "not_cancellable" };

/** A seller has moved it on: accepted, being made, handed over. */
function sellerHasIt(status: string | null): boolean {
  return status === "CONFIRMED" || status === "DELIVERED";
}

export async function cancelOrderAsBuyer(
  args: { slug: string; orderToken: string; reason: BuyerCancelReason; note: string | null },
  now: Date = new Date(),
): Promise<BuyerCancelResult> {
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
        fulfilmentStatus: true,
        paymentStatus: true,
        upiRef: true,
        paymentClaimedAt: true,
        paymentIssue: true,
        drop: { select: { closesAt: true } },
        vendor: { select: { isDemo: true } },
      },
    });
    if (!o) return { ok: false, error: "not_found" } as const;
    if (o.vendor.isDemo) return { ok: false, error: "demo_store" } as const;

    if (!buyerCanCancel(o, o.drop, now)) {
      return { ok: false, error: sellerHasIt(o.fulfilmentStatus) ? "already_accepted" : "not_cancellable" } as const;
    }

    const done = await cancelOrderByBuyer(tx, {
      vendorId: o.vendorId,
      transactionId: o.id,
      reason: args.reason,
      note: args.note,
      now,
    });
    if (!done) {
      // Lost a race: most likely the seller tapped Accept (or the buyer said "I've paid") just now.
      const fresh = await tx.transaction.findFirst({
        where: { id: o.id, vendorId: o.vendorId },
        select: { fulfilmentStatus: true },
      });
      return { ok: false, error: sellerHasIt(fresh?.fulfilmentStatus ?? null) ? "already_accepted" : "not_cancellable" } as const;
    }
    return { ok: true, vendorId: o.vendorId, billNumber: o.billNumber, dropId: o.dropId } as const;
  });
}
