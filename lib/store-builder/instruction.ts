/**
 * OWNER: agent B (phase 2). A free-text revision ("make the brownie box 650") → DraftPatch via the model.
 * STUB.
 */
import type { DraftPatch, ModelClient, StoreDraftData } from "@/lib/store-builder/types";

export async function instructionToPatch(
  _instruction: string,
  _draft: StoreDraftData,
  _client: ModelClient,
): Promise<DraftPatch> {
  throw new Error("not implemented");
}
