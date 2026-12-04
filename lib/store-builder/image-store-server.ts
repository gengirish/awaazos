/**
 * OWNER: agent B (phase 2). Draft images in the PRIVATE Blob store (STORE_BUILDER_BLOB_READ_WRITE_TOKEN).
 * STUB.
 */
import type { IngestedImage } from "@/lib/store-builder/types";

export async function putDraftImage(_draftId: string, _img: IngestedImage): Promise<{ blobUrl: string }> {
  throw new Error("not implemented");
}

/** Bytes of a stored draft image (for preview proxying and promotion to a public store image). */
export async function readDraftImage(_blobUrl: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
  throw new Error("not implemented");
}

/** Best effort; logs failures without URLs. */
export async function deleteDraftImageBlobs(_blobUrls: string[]): Promise<void> {
  throw new Error("not implemented");
}
