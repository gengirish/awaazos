/**
 * OWNER: agent A (phase 1). StoreDraftData → the createDemoStore input. Pure.
 * STUB.
 */
import type { DemoStoreCreateInput } from "@/lib/demo-store-schema";
import type { StoreDraftData } from "@/lib/store-builder/types";

export type CommitPlan = {
  input: DemoStoreCreateInput;
  /** Item names left out (no price, or placeholder), shown on the approval screen. */
  skipped: { key: string; name: string; reason: "no_price" | "placeholder" }[];
  /** StoreDraftImage ids to promote: logo, banner, and item photos keyed by item name. */
  images: { logoImageId: string | null; bannerImageId: string | null; itemImageIds: Record<string, string> };
};

/** Throws StoreBuilderError("invalid_input") when the draft cannot become a store (no name, no priced item). */
export function draftToCommitPlan(_draft: StoreDraftData, _draftId: string): CommitPlan {
  throw new Error("not implemented");
}
