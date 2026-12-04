/**
 * OWNER: agent B (phase 2). Text and/or images → validated Extraction via a vision model.
 * STUB.
 */
import type { Extraction, IngestedImage, ModelClient } from "@/lib/store-builder/types";

export async function extractStoreDetails(
  _input: { text?: string; images?: IngestedImage[] },
  _client: ModelClient,
): Promise<Extraction> {
  throw new Error("not implemented");
}
