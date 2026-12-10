import { deleteDemoStore } from "@/lib/demo-store";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { retentionCutoffs } from "@/lib/retention";
import { deleteDraftImageBlobs } from "@/lib/store-builder/image-store-server";
import { UNUSED_CLIENT_TTL_MS } from "@/lib/store-builder/oauth/config";
import { runOAuthRetention } from "@/lib/store-builder/oauth/tokens-server";
import { supportAccessRetentionCutoff } from "@/lib/support-access";

export type RetentionRunResult = {
  voiceLogsDeleted: number;
  receiptsDeleted: number;
  supportGrantsDeleted: number;
  /** Store-builder drafts past their expiry (any status), with their revisions, images and approvals. */
  storeDraftsDeleted: number;
  /** Unclaimed store-builder demo stores past `Vendor.demoExpiresAt`. */
  demoStoresDeleted: number;
  /** Lapsed approval requests, and approvals used or expired more than a week ago. */
  storeApprovalsDeleted: number;
  /** Store-builder MCP OAuth: expired codes and tokens, and registered clients never used in 30 days. */
  oauthRowsDeleted: number;
};

const DAY_MS = 24 * 60 * 60 * 1000;
/** Per run; the cron is daily, so a backlog drains over a few days without a long request. */
const DRAFT_BATCH = 500;
const DEMO_STORE_BATCH = 100;

/**
 * Deletes what has outlived lib/retention.ts, and support access grants a year
 * after they ended (lib/support-access.ts rule 6; their view logs cascade).
 * Also the store builder's leftovers (lib/store-builder/): expired drafts and their
 * private images, expired unclaimed demo stores, and stale approvals; and the MCP OAuth
 * server's expired codes and tokens and never-used clients (lib/store-builder/oauth/).
 * Idempotent: a second run the same day finds nothing to delete. Run by the
 * daily cron (app/api/cron/retention) and by hand through
 * POST /api/admin/retention/run.
 */
export async function runRetention(
  requestedBy: "cron" | "admin",
  now: Date = new Date(),
): Promise<RetentionRunResult> {
  const { voiceLogsBefore, receiptsBefore } = retentionCutoffs(now);
  const supportBefore = supportAccessRetentionCutoff(now);
  const [voice, receipts, support] = await prisma.$transaction([
    prisma.voiceParseLog.deleteMany({ where: { createdAt: { lt: voiceLogsBefore } } }),
    prisma.receipt.deleteMany({ where: { createdAt: { lt: receiptsBefore } } }),
    // Ended a year ago: by its own end, or by being turned off early.
    prisma.supportAccessGrant.deleteMany({
      where: { OR: [{ endsAt: { lt: supportBefore } }, { revokedAt: { lt: supportBefore } }] },
    }),
  ]);
  const storeBuilder = await runStoreBuilderRetention(now);
  const oauthRowsDeleted = await runOAuthRetention(now, UNUSED_CLIENT_TTL_MS);
  const result = {
    voiceLogsDeleted: voice.count,
    receiptsDeleted: receipts.count,
    supportGrantsDeleted: support.count,
    ...storeBuilder,
    oauthRowsDeleted,
  };
  logger.info({ event: "retention_run_complete", requestedBy, ...result }, "retention cleanup complete");
  return result;
}

async function deleteBlobsQuietly(urls: string[]): Promise<void> {
  if (urls.length === 0) return;
  try {
    await deleteDraftImageBlobs(urls);
  } catch (err) {
    // Never the URLs: they are private.
    logger.error({ event: "retention_draft_blob_delete_failed", count: urls.length, error: err instanceof Error ? err.name : "unknown" });
  }
}

/** The store-builder part of runRetention. Exported for tests. */
export async function runStoreBuilderRetention(
  now: Date,
): Promise<Pick<RetentionRunResult, "storeDraftsDeleted" | "demoStoresDeleted" | "storeApprovalsDeleted">> {
  // (a) Drafts past expiry, whatever their status (a committed draft's store lives on as a Vendor).
  const expired = await prisma.storeDraft.findMany({
    where: { expiresAt: { lt: now } },
    select: { id: true, images: { select: { blobUrl: true } } },
    orderBy: { expiresAt: "asc" },
    take: DRAFT_BATCH,
  });
  await deleteBlobsQuietly(expired.flatMap((d) => d.images.map((i) => i.blobUrl)));
  const drafts = expired.length
    ? await prisma.storeDraft.deleteMany({ where: { id: { in: expired.map((d) => d.id) }, expiresAt: { lt: now } } })
    : { count: 0 };

  // Images a closed draft should no longer hold (a commit or discard that died half way).
  const leftover = await prisma.storeDraftImage.findMany({
    where: { draft: { status: { in: ["COMMITTED", "DISCARDED"] } }, createdAt: { lt: new Date(now.getTime() - DAY_MS) } },
    select: { id: true, blobUrl: true },
    take: DRAFT_BATCH,
  });
  await deleteBlobsQuietly(leftover.map((i) => i.blobUrl));
  if (leftover.length) await prisma.storeDraftImage.deleteMany({ where: { id: { in: leftover.map((i) => i.id) } } });

  // (b) Unclaimed store-builder demo stores past their lapse date. Claiming clears isDemo and
  // demoExpiresAt, and deleteDemoStore re-scopes every delete to isDemo = true.
  const lapsed = await prisma.vendor.findMany({
    where: { isDemo: true, demoExpiresAt: { lt: now }, demoExternalRef: { not: null } },
    select: { demoExternalRef: true },
    orderBy: { demoExpiresAt: "asc" },
    take: DEMO_STORE_BATCH,
  });
  let demoStoresDeleted = 0;
  for (const v of lapsed) {
    try {
      await deleteDemoStore(v.demoExternalRef!, "retention");
      demoStoresDeleted++;
    } catch (err) {
      logger.error({ event: "retention_demo_store_delete_failed", error: err instanceof Error ? err.message : "unknown" });
    }
  }

  // (c) Approvals: lapsed requests at once; used or expired approvals after a week.
  const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
  const approvals = await prisma.storeDraftApproval.deleteMany({
    where: {
      OR: [
        { status: "PENDING", requestExpiresAt: { lt: now } },
        { status: "USED", usedAt: { lt: weekAgo } },
        { status: "APPROVED", approvalExpiresAt: { lt: weekAgo } },
      ],
    },
  });

  return { storeDraftsDeleted: drafts.count, demoStoresDeleted, storeApprovalsDeleted: approvals.count };
}
