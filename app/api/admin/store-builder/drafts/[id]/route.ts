import { NextResponse } from "next/server";

import { discardStoreDraftOp, getStoreDraftOp } from "@/lib/store-builder/service";

import { draftIdParam, storeBuilderRoute } from "../../shared";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

/** GET /api/admin/store-builder/drafts/[id] — SALES+, own drafts only (anyone else's is 404). */
export const GET = storeBuilderRoute<{ id: string }>(
  "GET /api/admin/store-builder/drafts/[id]",
  { write: false },
  async (_req, { params, caller }) => {
    const data = await getStoreDraftOp(caller, { draft_id: draftIdParam.parse(params.id) });
    return NextResponse.json({ data });
  },
);

/** DELETE /api/admin/store-builder/drafts/[id] — discards an open draft (and its photos). */
export const DELETE = storeBuilderRoute<{ id: string }>(
  "DELETE /api/admin/store-builder/drafts/[id]",
  { write: true },
  async (_req, { params, caller }) => {
    await discardStoreDraftOp(caller, { draft_id: draftIdParam.parse(params.id) });
    return NextResponse.json({ success: true });
  },
);
