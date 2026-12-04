/**
 * OWNER: agent B (phase 2). Image intake: decode base64 / fetch URL / bytes, enforce size and
 * type by magic bytes (JPEG, PNG, WebP), strip EXIF and other metadata. No Prisma.
 * STUB.
 */
import type { ImageInput, IngestedImage } from "@/lib/store-builder/types";

/** Throws StoreBuilderError("image_rejected") with the index and reason. */
export async function ingestImages(_inputs: ImageInput[]): Promise<IngestedImage[]> {
  throw new Error("not implemented");
}
