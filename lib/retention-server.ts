import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { retentionCutoffs } from "@/lib/retention";
import { supportAccessRetentionCutoff } from "@/lib/support-access";

export type RetentionRunResult = { voiceLogsDeleted: number; receiptsDeleted: number; supportGrantsDeleted: number };

/**
 * Deletes what has outlived lib/retention.ts, and support access grants a year
 * after they ended (lib/support-access.ts rule 6; their view logs cascade).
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
  const result = { voiceLogsDeleted: voice.count, receiptsDeleted: receipts.count, supportGrantsDeleted: support.count };
  logger.info({ event: "retention_run_complete", requestedBy, ...result }, "retention cleanup complete");
  return result;
}
