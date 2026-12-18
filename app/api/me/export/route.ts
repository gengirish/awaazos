import { NextResponse } from "next/server";

import { requireUser } from "@/lib/auth";
import { MAX_EXPORT_BYTES, exportFileName } from "@/lib/data-export";
import { buildDataExport } from "@/lib/data-export-server";
import { logger } from "@/lib/logger";
import { dataExportRateLimit, tooManyRequests } from "@/lib/ratelimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Data-subject access (DPDP right to access): the signed-in person's data as a
 * ZIP of spreadsheets. Called by Settings → Account → Download my data
 * (`components/settings/DownloadDataButton.tsx`). What goes in: `lib/data-export.ts`.
 *
 * - Any signed-in user: their login, plus every store where they are an active
 *   OWNER. Stores they only work at (manager, cashier) are their owner's to export.
 * - Not behind requireActiveBilling: a locked store keeps access to its records.
 * - 5 per user per hour.
 * - 413 `export_too_large` when the ZIP would pass Vercel's 4.5 MB response cap;
 *   the person is asked to email us and we send it another way.
 */
export async function GET() {
  try {
    const { user } = await requireUser();

    const limit = await dataExportRateLimit.check(user.id);
    if (!limit.ok) return tooManyRequests(limit, "data-export");

    const now = new Date();
    const started = Date.now();
    const { zip, storeCount, rowCount } = await buildDataExport(user.id, now);
    const ms = Date.now() - started;

    if (zip.byteLength > MAX_EXPORT_BYTES) {
      logger.warn({ event: "dsr_export_too_large", userId: user.id, storeCount, rowCount, bytes: zip.byteLength, ms });
      return NextResponse.json({ error: "export_too_large" }, { status: 413 });
    }

    logger.info({ event: "dsr_export", userId: user.id, storeCount, rowCount, bytes: zip.byteLength, ms });

    return new Response(zip as unknown as BodyInit, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${exportFileName(now)}"`,
        "Content-Length": String(zip.byteLength),
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logger.error({ event: "dsr_export_failed", err: err instanceof Error ? err.message : "unknown" });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
