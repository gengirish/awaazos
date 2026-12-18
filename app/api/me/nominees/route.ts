import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/auth";
import { nomineeListSchema } from "@/lib/data-nominee-schema";
import { loadNominees, saveNominees } from "@/lib/data-nominee-server";
import { logger } from "@/lib/logger";
import { nomineeSaveRateLimit, tooManyRequests } from "@/lib/ratelimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The signed-in person's nominees (DPDP s. 14), for Settings → Account → Nominee.
 * Rules in lib/data-nominee.ts. Any signed-in user, their own list only: no ids
 * are accepted. Not behind requireActiveBilling (a data right). Logs carry the
 * count, never a name or contact.
 */
export async function GET() {
  try {
    const { user } = await requireUser();
    return NextResponse.json({ data: await loadNominees(user.id) });
  } catch (err) {
    return failed(err, "nominees_load_failed");
  }
}

/** Replace the whole list: `{ nominees: [{ name, email, phone }] }`; an empty list removes them. */
export async function PUT(req: NextRequest) {
  try {
    const { user } = await requireUser();

    const limit = await nomineeSaveRateLimit.check(user.id);
    if (!limit.ok) return tooManyRequests(limit, "data-nominees");

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const parsed = nomineeListSchema(user.email).safeParse(body);
    if (!parsed.success) {
      // Issue paths and messages only: the values typed never go back or into a log.
      const issues = parsed.error.issues.map((i) => ({ path: i.path, message: i.message }));
      return NextResponse.json({ error: "Invalid nominees", issues }, { status: 400 });
    }

    const saved = await saveNominees(user.id, parsed.data);
    logger.info({ event: "dsr_nominees_saved", userId: user.id, count: saved.length });
    return NextResponse.json({ data: saved });
  } catch (err) {
    return failed(err, "nominees_save_failed");
  }
}

function failed(err: unknown, event: string) {
  if (err instanceof Error && err.message === "Unauthorized") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  logger.error({ event, err: err instanceof Error ? err.name : "unknown" });
  return NextResponse.json({ error: "Internal server error" }, { status: 500 });
}
