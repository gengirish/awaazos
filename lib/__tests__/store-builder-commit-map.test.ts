import { describe, expect, it, vi } from "vitest";

// lib/parse-menu.ts (name cleaning and matching) imports the Anthropic client, which reads env at import.
vi.mock("@/lib/env", () => ({ requireEnv: vi.fn(() => "test-key"), env: {} as Record<string, unknown> }));

import { demoStoreCreateSchema, findForbiddenPaymentField } from "@/lib/demo-store-schema";
import { draftToCommitPlan } from "@/lib/store-builder/commit-map";
import { draftExternalRef } from "@/lib/store-builder/constants";
import { extractionToDraft } from "@/lib/store-builder/draft-map";
import { applyDraftPatch } from "@/lib/store-builder/draft-patch";
import { StoreBuilderError } from "@/lib/store-builder/errors";
import { draftPatchSchema } from "@/lib/store-builder/types";
import {
  clothingFromChatText,
  homeBakeryFromProfile,
  jewelleryFromProductPhotos,
  visitingCardOnly,
} from "@/tests/store-builder/fixtures/extractions";

const ID = "cmdraft0001";

function invalid(fn: () => unknown): StoreBuilderError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(StoreBuilderError);
    expect((err as StoreBuilderError).code).toBe("invalid_input");
    return err as StoreBuilderError;
  }
  throw new Error("expected invalid_input");
}

describe("draftToCommitPlan — acceptance on the sample extractions", () => {
  it("home bakery: parses with demoStoreCreateSchema, unpriced items skipped", () => {
    const plan = draftToCommitPlan(extractionToDraft(homeBakeryFromProfile), ID);
    expect(() => demoStoreCreateSchema.parse(plan.input)).not.toThrow();
    expect(plan.input.external_ref).toBe(draftExternalRef(ID));
    expect(plan.input.sample_orders).toEqual([]);
    expect(plan.input.profile).toMatchObject({
      name: "Crumb & Co. Home Bakery",
      category: "home_bakery",
      area: "Baner, Pune",
      instagram: "crumb.and.co_pune",
      display_phone: "+919999912345",
      tagline: "Small-batch bakes from a Pune kitchen",
      theme: "orange",
    });
    expect(plan.input.items.map((i) => i.name)).toEqual(["Brownie Box", "Banana Walnut Loaf", "Choco Chip Cookies"]);
    expect(plan.input.items[0]).toMatchObject({ price_paise: 60000, unit: "box of 6", category: "Bakes" });
    expect(plan.skipped).toEqual([
      { key: "i3", name: "Chocolate Truffle Cake", reason: "no_price" },
      { key: "i5", name: "Lemon Tea Cake", reason: "no_price" },
    ]);
  });

  it("jewellery: variants flattened, VPA description blanked, placeholder tagline not carried", () => {
    const plan = draftToCommitPlan(extractionToDraft(jewelleryFromProductPhotos), ID);
    expect(() => demoStoreCreateSchema.parse(plan.input)).not.toThrow();
    expect(findForbiddenPaymentField(plan.input)).toBeNull();
    const byName = Object.fromEntries(plan.input.items.map((i) => [i.name, i]));
    expect(byName["Oxidised Jhumka Earrings (Small)"]!.price_paise).toBe(79900);
    // A size with no price uses the item's price.
    expect(byName["Oxidised Jhumka Earrings (Large)"]!.price_paise).toBe(89900);
    expect(byName["Kundan Choker Set (Gold finish)"]!.price_paise).toBe(249900);
    expect(byName["Pearl Drop Earrings"]!.description).toBeUndefined();
    expect(plan.input.profile.tagline).toBeUndefined();
    expect(plan.input.profile.theme).toBe("blue");
    expect(plan.input.profile.category).toBe("jewellery_accessories");
    expect(plan.skipped).toContainEqual({ key: "i4", name: "Beaded Anklet", reason: "no_price" });
  });

  it("visiting card: invalid_input (nothing priced), and the draft has questions, not priced invented items", () => {
    const draft = extractionToDraft(visitingCardOnly);
    expect(draft.items.every((i) => i.placeholder && i.pricePaise.value === null)).toBe(true);
    const err = invalid(() => draftToCommitPlan(draft, ID));
    expect(err.message).toMatch(/no real dishes yet/);
  });

  it("clothing chat: no name → invalid_input naming the fix; after patching, it parses", () => {
    const draft = extractionToDraft(clothingFromChatText);
    const err = invalid(() => draftToCommitPlan(draft, ID));
    expect(err.message).toMatch(/no name/);
    const named = applyDraftPatch(
      draft,
      draftPatchSchema.parse({ ops: [{ op: "set_profile", field: "name", value: "Kochi Threads" }] }),
    );
    const plan = draftToCommitPlan(named, ID);
    expect(plan.input.items.map((i) => [i.name, i.price_paise])).toEqual([
      ["Cotton Kurti (S)", 79900],
      ["Cotton Kurti (M)", 79900],
      ["Cotton Kurti (L)", 84900],
    ]);
    expect(plan.input.profile.display_phone).toBeUndefined();
  });
});

describe("draftToCommitPlan — rules", () => {
  it("variant with no price and no item price is skipped", () => {
    const draft = extractionToDraft(jewelleryFromProductPhotos);
    const jhumka = draft.items.find((i) => i.name.value === "Oxidised Jhumka Earrings")!;
    jhumka.pricePaise = { value: null, confidence: 0, source: "user" };
    const plan = draftToCommitPlan(draft, ID);
    expect(plan.input.items.some((i) => i.name === "Oxidised Jhumka Earrings (Large)")).toBe(false);
    expect(plan.skipped).toContainEqual({ key: jhumka.key, name: "Oxidised Jhumka Earrings (Large)", reason: "no_price" });
  });

  it("disambiguates names that collide case-insensitively", () => {
    const draft = extractionToDraft(homeBakeryFromProfile);
    draft.items[0]!.variants = [{ label: "Large", pricePaise: 90000 }];
    draft.items[1]!.name = { value: "Brownie box (large)", confidence: 1, source: "user" };
    const plan = draftToCommitPlan(draft, ID);
    const names = plan.input.items.map((i) => i.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    expect(() => demoStoreCreateSchema.parse(plan.input)).not.toThrow();
  });

  it("placeholder items are skipped as placeholder", () => {
    const draft = extractionToDraft(visitingCardOnly);
    const withReal = applyDraftPatch(
      draft,
      draftPatchSchema.parse({ ops: [{ op: "set_item", match: draft.items[0]!.key, set: { pricePaise: 12000 } }] }),
    );
    const plan = draftToCommitPlan(withReal, ID);
    expect(plan.input.items).toHaveLength(1);
    expect(plan.skipped.filter((s) => s.reason === "placeholder")).toHaveLength(2);
  });

  it("blanks a VPA in any optional text field (area, category) and refuses one in a name", () => {
    const draft = extractionToDraft(homeBakeryFromProfile);
    draft.profile.area = { value: "pay crumb@okicici", confidence: 1, source: "user" };
    draft.items[0]!.category = { value: "gpay me@ybl", confidence: 1, source: "user" };
    const plan = draftToCommitPlan(draft, ID);
    expect(plan.input.profile.area).toBeUndefined();
    expect(plan.input.items[0]!.category).toBeUndefined();
    expect(findForbiddenPaymentField(plan.input)).toBeNull();

    draft.items[1]!.name = { value: "Loaf pay@okaxis", confidence: 1, source: "user" };
    expect(invalid(() => draftToCommitPlan(draft, ID)).message).toMatch(/UPI id/);
  });

  it("keeps item photo ids keyed by final item name", () => {
    const draft = extractionToDraft(jewelleryFromProductPhotos);
    draft.items[0]!.imageId = "img_1";
    draft.logoImageId = "img_logo";
    const plan = draftToCommitPlan(draft, ID);
    expect(plan.images.logoImageId).toBe("img_logo");
    expect(plan.images.itemImageIds["Oxidised Jhumka Earrings (Small)"]).toBe("img_1");
    expect(plan.images.itemImageIds["Oxidised Jhumka Earrings (Large)"]).toBe("img_1");
  });

  it("does not mutate the draft", () => {
    const draft = extractionToDraft(jewelleryFromProductPhotos);
    const before = structuredClone(draft);
    draftToCommitPlan(draft, ID);
    expect(draft).toEqual(before);
  });

  it("missing category is refused with the fix", () => {
    const draft = extractionToDraft(homeBakeryFromProfile);
    draft.profile.category = { value: null, confidence: 0, source: "inferred" };
    expect(invalid(() => draftToCommitPlan(draft, ID)).message).toMatch(/set_category/);
  });
});
