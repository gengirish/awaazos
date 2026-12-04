import { describe, expect, it, vi } from "vitest";

// lib/parse-menu.ts (name cleaning and matching) imports the Anthropic client, which reads env at import.
vi.mock("@/lib/env", () => ({ requireEnv: vi.fn(() => "test-key"), env: {} as Record<string, unknown> }));

import { extractionToDraft } from "@/lib/store-builder/draft-map";
import { applyDraftPatch } from "@/lib/store-builder/draft-patch";
import { StoreBuilderError } from "@/lib/store-builder/errors";
import { draftPatchSchema, type DraftPatch, type StoreDraftData } from "@/lib/store-builder/types";
import { homeBakeryFromProfile, visitingCardOnly } from "@/tests/store-builder/fixtures/extractions";

const patch = (p: unknown): DraftPatch => draftPatchSchema.parse(p);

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

function bakery(): StoreDraftData {
  return extractionToDraft(homeBakeryFromProfile);
}

describe("applyDraftPatch", () => {
  it('"make the brownie box 650": set_item by name sets the price as a user value', () => {
    const d = bakery();
    const out = applyDraftPatch(d, patch({ ops: [{ op: "set_item", match: "brownie box", set: { pricePaise: 65000 } }] }));
    const box = out.items.find((i) => i.name.value === "Brownie Box")!;
    expect(box.pricePaise).toEqual({ value: 65000, confidence: 1, source: "user" });
  });

  it("is pure: the input draft is not mutated", () => {
    const d = bakery();
    const before = structuredClone(d);
    applyDraftPatch(
      d,
      patch({
        ops: [
          { op: "set_item", match: "i1", set: { pricePaise: 1 } },
          { op: "remove_item", match: "i2" },
          { op: "add_items", items: [{ name: "Jar Cake", pricePaise: 18000 }] },
          { op: "set_profile", field: "name", value: "New" },
        ],
      }),
    );
    expect(d).toEqual(before);
  });

  it("matches by key, exact name and fuzzy name", () => {
    const d = bakery();
    const out = applyDraftPatch(
      d,
      patch({
        ops: [
          { op: "set_item", match: "I2", set: { unit: "loaf" } },
          { op: "set_item", match: "Chocolate Truffle Cak", set: { pricePaise: 120000 } },
        ],
      }),
    );
    expect(out.items[1]!.unit.value).toBe("loaf");
    expect(out.items.find((i) => i.name.value === "Chocolate Truffle Cake")!.pricePaise.value).toBe(120000);
  });

  it("an ambiguous match throws invalid_input naming the op and listing items", () => {
    const d = applyDraftPatch(
      extractionToDraft(visitingCardOnly),
      patch({ ops: [{ op: "add_items", items: [{ name: "Brownie Box 6" }, { name: "Brownie Box 8" }] }] }),
    );
    // "Brownie Box 7" is equally close to both, so it must not guess.
    const err = invalid(() => applyDraftPatch(d, patch({ ops: [{ op: "set_item", match: "Brownie Box 7", set: { pricePaise: 5 } }] })));
    expect(err.message).toMatch(/ops\[0\] \(set_item\)/);
    expect(err.message).toMatch(new RegExp(d.items[0]!.key));
    expect(err.message).toMatch(new RegExp(d.items[1]!.key));
  });

  it("no match throws invalid_input with the current items", () => {
    const err = invalid(() => applyDraftPatch(bakery(), patch({ ops: [{ op: "set_item", match: "samosa", set: { pricePaise: 5 } }] })));
    expect(err.message).toMatch(/no item matches "samosa"/);
    expect(err.message).toMatch(/i1 "Brownie Box"/);
  });

  it("names the failing op index in a multi-op patch and applies nothing", () => {
    const err = invalid(() =>
      applyDraftPatch(
        bakery(),
        patch({ ops: [{ op: "set_theme", value: "green" }, { op: "remove_item", match: "nope" }] }),
      ),
    );
    expect(err.message).toMatch(/ops\[1\] \(remove_item\)/);
  });

  it("set_profile phone validates an Indian mobile; instagram is normalised", () => {
    const d = bakery();
    const err = invalid(() => applyDraftPatch(d, patch({ ops: [{ op: "set_profile", field: "phone", value: "12345" }] })));
    expect(err.message).toMatch(/Indian mobile/);
    const out = applyDraftPatch(
      d,
      patch({
        ops: [
          { op: "set_profile", field: "whatsapp", value: "99999 22222" },
          { op: "set_profile", field: "instagram", value: "https://instagram.com/New.Handle/" },
        ],
      }),
    );
    expect(out.profile.whatsapp).toEqual({ value: "+919999922222", confidence: 1, source: "user" });
    expect(out.profile.instagram.value).toBe("new.handle");
    invalid(() => applyDraftPatch(d, patch({ ops: [{ op: "set_profile", field: "instagram", value: "not a handle!" }] })));
  });

  it("set_category, set_fulfilment, set_languages, set_theme, tagline", () => {
    const out = applyDraftPatch(
      bakery(),
      patch({
        ops: [
          { op: "set_category", value: "sweets" },
          { op: "set_fulfilment", value: "both" },
          { op: "set_languages", value: ["hi", "en"] },
          { op: "set_theme", value: "purple" },
          { op: "set_profile", field: "tagline", value: "  Fresh   mithai daily " },
        ],
      }),
    );
    expect(out.profile.category).toEqual({ value: "sweets", confidence: 1, source: "user" });
    expect(out.profile.fulfilment).toBe("both");
    expect(out.profile.languages).toEqual(["hi", "en"]);
    expect(out.profile.theme.value).toBe("purple");
    expect(out.profile.tagline).toEqual({ value: "Fresh mithai daily", confidence: 1, source: "user" });
  });

  it("add_items gets fresh keys, never reuses removed ones, and replaces placeholders", () => {
    const card = extractionToDraft(visitingCardOnly);
    const out = applyDraftPatch(
      card,
      patch({ ops: [{ op: "add_items", items: [{ name: "rajma chawal", pricePaise: 15000 }, { name: "Kadhi Pakora" }] }] }),
    );
    expect(out.items.map((i) => i.key)).toEqual([`i${card.nextItemNo}`, `i${card.nextItemNo + 1}`]);
    expect(out.items[0]!.name.value).toBe("Rajma Chawal");
    const removed = applyDraftPatch(out, patch({ ops: [{ op: "remove_item", match: "Kadhi Pakora" }] }));
    const again = applyDraftPatch(removed, patch({ ops: [{ op: "add_items", items: [{ name: "Aloo Paratha" }] }] }));
    expect(again.items.at(-1)!.key).toBe(`i${card.nextItemNo + 2}`);
  });

  it("add_items refuses a duplicate name", () => {
    invalid(() => applyDraftPatch(bakery(), patch({ ops: [{ op: "add_items", items: [{ name: "BROWNIE BOX" }] }] })));
  });

  it("a placeholder item given a real price stops being a placeholder", () => {
    const card = extractionToDraft(visitingCardOnly);
    const key = card.items[0]!.key;
    const out = applyDraftPatch(card, patch({ ops: [{ op: "set_item", match: key, set: { pricePaise: 12000 } }] }));
    const it = out.items[0]!;
    expect(it.placeholder).toBe(false);
    expect(it.name.value).not.toMatch(/Sample/);
    expect(it.name.source).toBe("user");
  });

  it("set_item replaces variants and renames", () => {
    const out = applyDraftPatch(
      bakery(),
      patch({
        ops: [
          {
            op: "set_item",
            match: "i1",
            set: { name: "Fudge Brownie Box", variants: [{ label: "6 pc", pricePaise: 60000 }, { label: "12 pc", pricePaise: 110000 }] },
          },
        ],
      }),
    );
    expect(out.items[0]!.name.value).toBe("Fudge Brownie Box");
    expect(out.items[0]!.variants).toHaveLength(2);
  });
});
