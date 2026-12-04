/**
 * OWNER: agent A (phase 1). Applies a validated DraftPatch to a draft. Pure; returns a new object.
 * STUB.
 */
import type { DraftPatch, StoreDraftData } from "@/lib/store-builder/types";

/** Throws StoreBuilderError("invalid_input") naming the op that could not apply (e.g. no item matches). */
export function applyDraftPatch(_draft: StoreDraftData, _patch: DraftPatch): StoreDraftData {
  throw new Error("not implemented");
}
