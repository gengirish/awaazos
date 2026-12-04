import { NextResponse } from "next/server";
import { z } from "zod";

import { addProductsOp, updateStoreDraftOp } from "@/lib/store-builder/service";
import { draftPatchSchema } from "@/lib/store-builder/types";

import { chatImagesSchema, draftIdParam, readCappedJson, storeBuilderRoute } from "../../../shared";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

/** Same cap as update_store_draft's instruction. */
const INSTRUCTION_MAX = 1000;

const messageSchema = z
  .object({
    text: z.string().trim().min(1).max(INSTRUCTION_MAX).optional(),
    images: chatImagesSchema.optional(),
    patch: draftPatchSchema.optional(),
    expected_revision: z.number().int().min(1).optional(),
  })
  .strict()
  .refine((v) => v.text || v.images || v.patch, "Send a message, photos or a change")
  .refine((v) => !(v.patch && (v.text || v.images)), "Send a change on its own, without text or photos");

/**
 * POST /api/admin/store-builder/drafts/[id]/messages — a follow-up chat message on the caller's
 * own draft. Routing only (the service holds every rule):
 *   - patch            → update_store_draft { patch }
 *   - photos (± text)  → add_products { images } — the text is not read with photos (`text_ignored`)
 *   - text alone       → update_store_draft { instruction }
 */
export const POST = storeBuilderRoute<{ id: string }>(
  "POST /api/admin/store-builder/drafts/[id]/messages",
  { write: true },
  async (req, { params, caller }) => {
    const draftId = draftIdParam.parse(params.id);
    const body = messageSchema.parse(await readCappedJson(req));
    const expected = body.expected_revision;

    if (body.patch) {
      const data = await updateStoreDraftOp(caller, { draft_id: draftId, patch: body.patch, expected_revision: expected });
      return NextResponse.json({ data: { ...data, text_ignored: false } });
    }
    if (body.images) {
      const data = await addProductsOp(caller, { draft_id: draftId, images: body.images, expected_revision: expected });
      return NextResponse.json({ data: { ...data, text_ignored: Boolean(body.text) } });
    }
    const data = await updateStoreDraftOp(caller, { draft_id: draftId, instruction: body.text, expected_revision: expected });
    return NextResponse.json({ data: { ...data, text_ignored: false } });
  },
);
