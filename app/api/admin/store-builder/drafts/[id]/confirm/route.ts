import { NextResponse } from "next/server";
import { z } from "zod";

import { confirmStoreDraftOp } from "@/lib/store-builder/service";

import { draftIdParam, readCappedJson, storeBuilderRoute } from "../../../shared";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

const confirmSchema = z.object({ revision: z.number().int().min(1) }).strict();

/**
 * POST /api/admin/store-builder/drafts/[id]/confirm { revision } — creates the demo store, only
 * if the user approved exactly this revision on the approval screen (else 403 approval_required).
 */
export const POST = storeBuilderRoute<{ id: string }>(
  "POST /api/admin/store-builder/drafts/[id]/confirm",
  { write: true },
  async (req, { params, caller }) => {
    const draftId = draftIdParam.parse(params.id);
    const { revision } = confirmSchema.parse(await readCappedJson(req));
    const data = await confirmStoreDraftOp(caller, { draft_id: draftId, revision });
    return NextResponse.json({ data });
  },
);
