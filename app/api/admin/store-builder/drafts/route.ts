import { NextResponse } from "next/server";
import { z } from "zod";

import { MAX_TEXT_CHARS } from "@/lib/store-builder/constants";
import { createStoreDraftOp, listStoreDraftsOp } from "@/lib/store-builder/service";

import { chatImagesSchema, readCappedJson, storeBuilderRoute } from "../shared";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

const createSchema = z
  .object({
    text: z.string().trim().min(1).max(MAX_TEXT_CHARS).optional(),
    images: chatImagesSchema.optional(),
  })
  .strict()
  .refine((v) => v.text || v.images, "Send a message, photos, or both");

/** GET /api/admin/store-builder/drafts — platform SALES+. The caller's own drafts, newest first. */
export const GET = storeBuilderRoute<Record<string, never>>(
  "GET /api/admin/store-builder/drafts",
  { write: false },
  async (_req, { caller }) => {
    const { drafts } = await listStoreDraftsOp(caller);
    return NextResponse.json({ data: drafts });
  },
);

/**
 * POST /api/admin/store-builder/drafts — platform SALES+. The chat's first message: text and/or
 * photos (base64, downscaled in the browser) → a new draft and its one-screen summary.
 */
export const POST = storeBuilderRoute<Record<string, never>>(
  "POST /api/admin/store-builder/drafts",
  { write: true },
  async (req, { caller }) => {
    const body = createSchema.parse(await readCappedJson(req));
    const data = await createStoreDraftOp(caller, { text: body.text, images: body.images });
    return NextResponse.json({ data }, { status: 201 });
  },
);
