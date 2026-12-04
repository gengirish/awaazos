import { NextResponse } from "next/server";

import { requestStoreApprovalOp } from "@/lib/store-builder/service";

import { draftIdParam, storeBuilderRoute } from "../../../shared";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * POST /api/admin/store-builder/drafts/[id]/approval — asks for approval of the draft's current
 * revision. Creates a PENDING request and returns its link only; the approval itself is
 * recorded solely on /approve/<id>, in the user's own signed-in session.
 */
export const POST = storeBuilderRoute<{ id: string }>(
  "POST /api/admin/store-builder/drafts/[id]/approval",
  { write: true },
  async (_req, { params, caller }) => {
    const r = await requestStoreApprovalOp(caller, { draft_id: draftIdParam.parse(params.id) });
    return NextResponse.json(
      { data: { approval_url: r.approval_url, revision: r.revision, link_expires_at: r.link_expires_at } },
      { status: 201 },
    );
  },
);
