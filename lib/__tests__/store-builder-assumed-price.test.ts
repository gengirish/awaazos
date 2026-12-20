import { describe, expect, it, vi } from "vitest";

// lib/parse-menu.ts (name cleaning and matching) imports the Anthropic client, which reads env at import.
vi.mock("@/lib/env", () => ({ requireEnv: vi.fn(() => "test-key"), env: {} as Record<string, unknown> }));

import { demoStoreCreateSchema } from "@/lib/demo-store-schema";
import { samplePriceNotice } from "@/lib/sample-price";
import { draftToCommitPlan } from "@/lib/store-builder/commit-map";
import { draftSummary, extractionToDraft } from "@/lib/store-builder/draft-map";
import { applyDraftPatch } from "@/lib/store-builder/draft-patch";
import { draftPatchSchema, type DraftPatch, type StoreDraftData } from "@/lib/store-builder/types";
import { homeBakeryFromProfile } from "@/tests/store-builder/fixtures/extractions";

const patch = (p: unknown): DraftPatch => draftPatchSchema.parse(p);
const named = (d: StoreDraftData) => applyDraftPatch(d, patch({ ops: [{ op: "set_profile", field: "name", value: "Test Bakes" }] }));
const bakery = () => named(extractionToDraft(homeBakeryFromProfile));

describe("assumed prices (DraftItem.priceAssumed)", () => {
  it("set_item with priceAssumed marks the item; the store gets sample_price", () => {
    const d = applyDraftPatch(
      bakery(),
      patch({ ops: [{ op: "set_item", match: "brownie box", set: { pricePaise: 45000, priceAssumed: true } }] }),
    );
    const box = d.items.find((i) => i.name.value === "Brownie Box")!;
    expect(box.priceAssumed).toBe(true);
    const plan = draftToCommitPlan(d, "cmdraft0001");
    const row = plan.input.items.find((i) => i.name === "Brownie Box")!;
    expect(row.sample_price).toBe(true);
    expect(demoStoreCreateSchema.safeParse({ ...plan.input, external_ref: "sb-cmdraft0001" }).success).toBe(true);
  });

  it("a price set without priceAssumed is the seller's and clears the mark", () => {
    let d = applyDraftPatch(
      bakery(),
      patch({ ops: [{ op: "set_item", match: "brownie box", set: { pricePaise: 45000, priceAssumed: true } }] }),
    );
    d = applyDraftPatch(d, patch({ ops: [{ op: "set_item", match: "brownie box", set: { pricePaise: 65000 } }] }));
    const box = d.items.find((i) => i.name.value === "Brownie Box")!;
    expect(box.priceAssumed).toBeUndefined();
    expect(draftToCommitPlan(d, "cmdraft0001").input.items.find((i) => i.name === "Brownie Box")!.sample_price).toBeUndefined();
  });

  it("an edit that doesn't touch the price keeps the mark", () => {
    let d = applyDraftPatch(
      bakery(),
      patch({ ops: [{ op: "set_item", match: "brownie box", set: { pricePaise: 45000, priceAssumed: true } }] }),
    );
    d = applyDraftPatch(d, patch({ ops: [{ op: "set_item", match: "brownie box", set: { description: "Fudgy, 6 pieces" } }] }));
    expect(d.items.find((i) => i.name.value === "Brownie Box")!.priceAssumed).toBe(true);
  });

  it("priceAssumed without any price marks nothing", () => {
    const d = applyDraftPatch(
      bakery(),
      patch({ ops: [{ op: "add_items", items: [{ name: "Cookie Tin", priceAssumed: true }] }] }),
    );
    expect(d.items.find((i) => i.name.value === "Cookie Tin")!.priceAssumed).toBeUndefined();
  });

  it("add_items with priceAssumed marks the new item; the summary says so", () => {
    const d = applyDraftPatch(
      bakery(),
      patch({ ops: [{ op: "add_items", items: [{ name: "Cookie Tin", pricePaise: 35000, priceAssumed: true }] }] }),
    );
    expect(d.items.find((i) => i.name.value === "Cookie Tin")!.priceAssumed).toBe(true);
    const s = draftSummary(d, { draftId: "cmdraft0001", revision: 2, status: "open", previewUrl: null, expiresAt: new Date() });
    expect(s.text).toMatch(/Cookie Tin: ₹350(\.00)? \(assumed, shown as Sample price\)/);
  });
});

describe("samplePriceNotice", () => {
  it("is null when no price is a sample", () => {
    expect(samplePriceNotice([{ priceIsSample: false }])).toBeNull();
    expect(samplePriceNotice([])).toBeNull();
  });
  it("says all prices are samples when every one is", () => {
    expect(samplePriceNotice([{ priceIsSample: true }, { priceIsSample: true }])).toMatch(/^Prices here are samples/);
  });
  it("points at the marked ones when only some are", () => {
    expect(samplePriceNotice([{ priceIsSample: true }, { priceIsSample: false }])).toMatch(/marked “Sample price”/);
  });
});
