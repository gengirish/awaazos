import { waitUntil } from "@vercel/functions";
import { NextResponse } from "next/server";

import {
  SubscriptionCancelError,
  cancelStoreSubscriptions,
  deleteStoreFiles,
  storesDeletedWithUser,
} from "@/lib/account-deletion-server";
import { requireUser } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Data-subject erasure endpoint (DPDP right to erasure). Called by
 * Settings → Account → Delete account (`components/settings/DeleteAccountButton.tsx`).
 * Rules in `lib/account-deletion.ts`.
 *
 * Behaviour:
 * - Cancels, at Razorpay and before anything is deleted, the platform
 *   subscription of every store that goes. If that fails, nothing is deleted
 *   (502 `subscription_cancel_failed`): a deleted store must never keep paying.
 * - Deletes the authenticated user account.
 * - If the user is the ONLY active OWNER of a vendor, that vendor is deleted
 *   as well (cascade removes menu, transactions, receipts, staff, logs).
 * - If a vendor has additional OWNERs, vendor data is preserved and only this
 *   user's membership is removed via user delete cascade.
 * - After the commit, removes the deleted stores' Blob files (photos, payment
 *   screenshots) in the background.
 *
 * Caller should sign out on success.
 */
export async function DELETE() {
  try {
    const { user } = await requireUser();

    const going = await storesDeletedWithUser(user.id);
    try {
      await cancelStoreSubscriptions(going.map((s) => s.id));
    } catch (err) {
      if (err instanceof SubscriptionCancelError) {
        return NextResponse.json({ error: "subscription_cancel_failed" }, { status: 502 });
      }
      throw err;
    }

    const summary = await prisma.$transaction(async (tx) => {
      const memberships = await tx.staffMember.count({ where: { userId: user.id, isActive: true } });
      const deletedVendorIds = (await storesDeletedWithUser(user.id, { db: tx })).map((s) => s.id);

      if (deletedVendorIds.length > 0) {
        await tx.vendor.deleteMany({
          where: { id: { in: deletedVendorIds } },
        });
      }

      await tx.user.delete({ where: { id: user.id } });

      return {
        deletedUserId: user.id,
        deletedVendorIds,
        membershipsRemoved: memberships,
      };
    });

    if (summary.deletedVendorIds.length > 0) {
      waitUntil(deleteStoreFiles(summary.deletedVendorIds));
    }

    logger.info(
      {
        event: "dsr_delete_me_success",
        userId: summary.deletedUserId,
        deletedVendorCount: summary.deletedVendorIds.length,
        membershipsRemoved: summary.membershipsRemoved,
      },
      "account deletion completed",
    );

    return NextResponse.json(
      {
        ok: true,
        ...summary,
        message: "Account deletion completed. Please sign in again if needed.",
      },
      { status: 200 },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown";
    if (message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logger.error({ event: "dsr_delete_me_failed", error: message }, "account deletion failed");
    return NextResponse.json({ error: "Could not delete account" }, { status: 500 });
  }
}
