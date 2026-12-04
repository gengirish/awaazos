/**
 * OWNER: agent A (phase 1). Extraction → StoreDraftData, open questions, summary text. Pure.
 * STUB: signatures are the contract; bodies are replaced by the owner.
 */
import type { DraftSummary, Extraction, OpenQuestion, StoreDraftData } from "@/lib/store-builder/types";

/** A fresh draft from one extraction. Never invents prices; fills gaps with marked placeholders. */
export function extractionToDraft(_ex: Extraction): StoreDraftData {
  throw new Error("not implemented");
}

/** add_products / a later image: merge an extraction's items (and only empty profile fields) into a draft. */
export function mergeExtractionIntoDraft(_draft: StoreDraftData, _ex: Extraction): StoreDraftData {
  throw new Error("not implemented");
}

/** Missing first, then low confidence, then placeholders. */
export function openQuestions(_draft: StoreDraftData): OpenQuestion[] {
  throw new Error("not implemented");
}

/** The one-screen summary. */
export function draftSummary(
  _draft: StoreDraftData,
  _meta: { draftId: string; revision: number; status: DraftSummary["status"]; previewUrl: string | null; expiresAt: Date },
): DraftSummary {
  throw new Error("not implemented");
}
