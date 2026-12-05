import { NextResponse } from "next/server";

import { loadDraftImageForPreview } from "@/lib/store-builder/drafts-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/preview/<draftId>.<token>/image/<imageId>: one image of a store-builder draft,
 * streamed from the PRIVATE draft Blob store for the preview page. Re-verifies the preview
 * token, that the draft is open and unexpired, and that the image belongs to that draft;
 * anything else is the same 404. Never cached, never indexed, never logs the URL.
 */
const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp"]);

function notFound() {
  return NextResponse.json({ error: "Not found" }, { status: 404, headers: { "X-Robots-Tag": "noindex", "Cache-Control": "private, no-store" } });
}

export async function GET(_req: Request, props: { params: Promise<{ param: string; imageId: string }> }) {
  const { param, imageId } = await props.params;
  if (typeof imageId !== "string" || !/^[a-z0-9]{10,40}$/.test(imageId)) return notFound();
  try {
    const image = await loadDraftImageForPreview(param, imageId);
    if (!image || !ALLOWED.has(image.mime)) return notFound();
    return new NextResponse(Buffer.from(image.bytes), {
      status: 200,
      headers: {
        "Content-Type": image.mime,
        "Content-Length": String(image.bytes.byteLength),
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    });
  } catch (err) {
    console.error(JSON.stringify({ event: "draft_preview_image_failed", error: err instanceof Error ? err.name : "unknown" }));
    return NextResponse.json({ error: "Internal server error" }, { status: 500, headers: { "Cache-Control": "private, no-store" } });
  }
}
