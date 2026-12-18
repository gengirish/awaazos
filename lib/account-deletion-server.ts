import { StaffRole, type Prisma } from "@prisma/client";
import { del, list } from "@vercel/blob";

import { CANCELLABLE_SUBSCRIPTION_STATUSES, type DeletedStore } from "@/lib/account-deletion";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { paymentProofToken } from "@/lib/payment-proof";
import { prisma } from "@/lib/prisma";
import { cancelSubscription, fetchSubscription } from "@/lib/razorpay";

/**
 * Database and provider side of deleting your own account. Rules in the header
 * of `lib/account-deletion.ts`; the route is `DELETE /api/me`.
 */

type Db = Prisma.TransactionClient | typeof prisma;

/**
 * Stores that go with this user: those where they are an active OWNER and no
 * other active OWNER exists. `firstVendorId` (the store on screen) is listed
 * first, so the dialog asks for the name the person is looking at.
 */
export async function storesDeletedWithUser(
  userId: string,
  opts: { db?: Db; firstVendorId?: string } = {},
): Promise<DeletedStore[]> {
  const db = opts.db ?? prisma;
  const owned = await db.staffMember.findMany({
    where: { userId, isActive: true, role: StaffRole.OWNER },
    select: { vendor: { select: { id: true, name: true } } },
    orderBy: { createdAt: "asc" },
  });
  if (owned.length === 0) return [];

  const ownedIds = owned.map((m) => m.vendor.id);
  const shared = await db.staffMember.groupBy({
    by: ["vendorId"],
    where: { vendorId: { in: ownedIds }, role: StaffRole.OWNER, isActive: true, NOT: { userId } },
  });
  const sharedIds = new Set(shared.map((r) => r.vendorId));

  const stores = owned.map((m) => m.vendor).filter((v) => !sharedIds.has(v.id));
  const first = opts.firstVendorId;
  return first ? [...stores.filter((s) => s.id === first), ...stores.filter((s) => s.id !== first)] : stores;
}

type SubOnFile = { vendorId: string; subId: string; status: string | null };

/** Subscription ids on file for these stores (the store's own `razorpaySubId`), with the last status we recorded. */
export async function subscriptionsOnFile(vendorIds: readonly string[]): Promise<SubOnFile[]> {
  if (vendorIds.length === 0) return [];
  const rows = await prisma.vendorSettings.findMany({
    where: { vendorId: { in: [...vendorIds] }, razorpaySubId: { not: null } },
    select: { vendorId: true, razorpaySubId: true, razorpaySubStatus: true },
  });
  return rows.flatMap((r) =>
    r.razorpaySubId ? [{ vendorId: r.vendorId, subId: r.razorpaySubId, status: r.razorpaySubStatus }] : [],
  );
}

/**
 * For the dialog only: does one of these stores look like it could still be
 * charged, by the status we last recorded? Deletion itself asks Razorpay.
 */
export async function deletionCancelsSubscription(vendorIds: readonly string[]): Promise<boolean> {
  const subs = await subscriptionsOnFile(vendorIds);
  return subs.some((s) => s.status === null || CANCELLABLE_SUBSCRIPTION_STATUSES.has(s.status));
}

export class SubscriptionCancelError extends Error {}

function maskId(id: string): string {
  return id.length <= 4 ? "****" : `…${id.slice(-4)}`;
}

/**
 * Stop every platform subscription that could still charge one of these
 * stores, now rather than at the cycle end: the store is about to stop
 * existing. Throws `SubscriptionCancelError` on any failure, so the caller
 * deletes nothing and nobody is charged for a store that is gone. A store
 * with no subscription on file never calls Razorpay.
 */
export async function cancelStoreSubscriptions(vendorIds: readonly string[]): Promise<number> {
  const subs = await subscriptionsOnFile(vendorIds);
  let cancelled = 0;
  for (const { subId } of subs) {
    try {
      const sub = await fetchSubscription(subId);
      if (!CANCELLABLE_SUBSCRIPTION_STATUSES.has(sub.status)) continue;
      await cancelSubscription(subId, false);
      cancelled++;
      logger.info({ event: "dsr_delete_sub_cancelled", sub: maskId(subId), was: sub.status }, "subscription cancelled for deletion");
    } catch (err) {
      logger.error(
        { event: "dsr_delete_sub_cancel_failed", sub: maskId(subId), error: err instanceof Error ? err.message : "unknown" },
        "could not cancel subscription before deletion",
      );
      throw new SubscriptionCancelError("subscription_cancel_failed");
    }
  }
  return cancelled;
}

/**
 * Where a store's files live in Blob. Every upload path is keyed on the
 * vendor id (`lib/store-image.ts`, `lib/demo-store-image.ts`,
 * `app/api/menu/[id]/image(s)`, `lib/store-builder/commit-server.ts`,
 * `lib/payment-proof.ts`), so clearing these prefixes also removes photos a
 * later upload replaced without deleting.
 */
export function storeBlobPrefixes(vendorId: string): { publicStore: string[]; privateProofs: string[] } {
  return {
    publicStore: [`store/${vendorId}/`, `menu/${vendorId}/`],
    privateProofs: [`payment-proof/${vendorId}/`],
  };
}

const DELETE_BATCH = 100;

async function deletePrefix(prefix: string, token: string): Promise<number> {
  let removed = 0;
  let cursor: string | undefined;
  do {
    const page = await list({ prefix, token, cursor, limit: 1000 });
    const urls = page.blobs.map((b) => b.url);
    for (let i = 0; i < urls.length; i += DELETE_BATCH) {
      await del(urls.slice(i, i + DELETE_BATCH), { token });
      removed += Math.min(DELETE_BATCH, urls.length - i);
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return removed;
}

/**
 * Remove the deleted stores' photos and payment screenshots. Runs after the
 * database commit (in `waitUntil`): the rows are already gone, so a failure
 * here is logged and never undoes or fails the deletion. A store with no
 * Blob token configured has nothing to remove.
 */
export async function deleteStoreFiles(vendorIds: readonly string[]): Promise<void> {
  const publicToken = env.BLOB_READ_WRITE_TOKEN || null;
  const proofToken = paymentProofToken();
  for (const vendorId of vendorIds) {
    const prefixes = storeBlobPrefixes(vendorId);
    const jobs: [string, string | null][] = [
      ...prefixes.publicStore.map((p): [string, string | null] => [p, publicToken]),
      ...prefixes.privateProofs.map((p): [string, string | null] => [p, proofToken]),
    ];
    for (const [prefix, token] of jobs) {
      if (!token) continue;
      try {
        const removed = await deletePrefix(prefix, token);
        logger.info({ event: "dsr_delete_files", vendorId, prefix: prefix.split("/")[0], removed }, "store files removed");
      } catch (err) {
        logger.error(
          { event: "dsr_delete_files_failed", vendorId, prefix: prefix.split("/")[0], error: err instanceof Error ? err.message : "unknown" },
          "orphaned store files after deletion",
        );
      }
    }
  }
}
