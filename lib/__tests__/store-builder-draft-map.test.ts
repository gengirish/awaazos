import { describe, expect, it, vi } from "vitest";

// lib/parse-menu.ts (name cleaning and matching) imports the Anthropic client, which reads env at import.
vi.mock("@/lib/env", () => ({ requireEnv: vi.fn(() => "test-key"), env: {} as Record<string, unknown> }));

import { MAX_DRAFT_ITEMS } from "@/lib/store-builder/constants";
import {
  draftSummary,
  extractionToDraft,
  mergeExtractionIntoDraft,
  nearestTheme,
  openQuestions,
} from "@/lib/store-builder/draft-map";
import type { Extraction } from "@/lib/store-builder/types";
import {
  clothingFromChatText,
  f,
  homeBakeryFromProfile,
  item,
  jewelleryFromProductPhotos,
  visitingCardOnly,
} from "@/tests/store-builder/fixtures/extractions";

const META = {
  draftId: "cdraft123",
  revision: 1,
  status: "open" as const,
  previewUrl: "https://example.test/store-drafts/cdraft123/preview",
  expiresAt: new Date("2026-12-11T10:00:00Z"),
};

/** Distinct pseudo-random names (no two ≥ 0.85 similar). */
function randomNames(n: number): string[] {
  let seed = 42;
  const letter = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return String.fromCharCode(97 + (seed % 26));
  };
  return Array.from({ length: n }, () => Array.from({ length: 10 }, letter).join(""));
}

describe("extractionToDraft", () => {
  it("maps the home bakery profile, normalising handle and phone", () => {
    const d = extractionToDraft(homeBakeryFromProfile);
    expect(d.schemaVersion).toBe(1);
    expect(d.profile.name.value).toBe("Crumb & Co. Home Bakery");
    expect(d.profile.category.value).toBe("home_bakery");
    expect(d.profile.instagram.value).toBe("crumb.and.co_pune");
    expect(d.profile.whatsapp.value).toBe("+919999912345");
    expect(d.profile.languages).toEqual(["en"]);
    expect(d.profile.fulfilment).toBe("pickup");
    expect(d.profile.cutoffHint.value).toMatch(/Thursday/);
    expect(d.notes).toContain("The cake price is written as 'DM for price'.");
  });

  it("never invents a price: null stays null and becomes a missing question", () => {
    const d = extractionToDraft(homeBakeryFromProfile);
    const cake = d.items.find((i) => i.name.value === "Chocolate Truffle Cake")!;
    expect(cake.pricePaise.value).toBeNull();
    const qs = openQuestions(d);
    expect(qs).toContainEqual(
      expect.objectContaining({ path: `items.${cake.key}.pricePaise`, severity: "missing" }),
    );
  });

  it("dedupes items by name and fills gaps from the duplicate", () => {
    const d = extractionToDraft(homeBakeryFromProfile);
    const boxes = d.items.filter((i) => i.name.value?.toLowerCase() === "brownie box");
    expect(boxes).toHaveLength(1);
    expect(boxes[0]!.pricePaise.value).toBe(60000);
    expect(d.items.map((i) => i.key)).toEqual(["i1", "i2", "i3", "i4", "i5"]);
    expect(d.nextItemNo).toBe(6);
  });

  it("keeps variants on the item", () => {
    const d = extractionToDraft(jewelleryFromProductPhotos);
    const jhumka = d.items.find((i) => i.name.value === "Oxidised Jhumka Earrings")!;
    expect(jhumka.variants).toEqual([
      { label: "Small", pricePaise: 79900 },
      { label: "Large", pricePaise: null },
    ]);
  });

  it("marks a missing tagline as a [Sample] placeholder", () => {
    const d = extractionToDraft(jewelleryFromProductPhotos);
    expect(d.profile.tagline.source).toBe("placeholder");
    expect(d.profile.tagline.value).toMatch(/^\[Sample\] /);
  });

  it("maps brand colours to the nearest theme by hue, confidence ≤ 0.6", () => {
    const d = extractionToDraft(jewelleryFromProductPhotos);
    expect(d.profile.theme.value).toBe("blue");
    expect(d.profile.theme.source).toBe("inferred");
    expect(d.profile.theme.confidence).toBeLessThanOrEqual(0.6);
    expect(nearestTheme("#1fa34a")).toBe("green");
    expect(nearestTheme("#d61f1f")).toBe("red");
    expect(nearestTheme("#808080")).toBeNull();
  });

  it("no brand colour → orange placeholder", () => {
    const d = extractionToDraft(visitingCardOnly);
    expect(d.profile.theme).toEqual({ value: "orange", confidence: 0, source: "placeholder" });
  });

  it("visiting card: placeholder items with no price, no invented items, open questions", () => {
    const d = extractionToDraft(visitingCardOnly);
    expect(d.items.length).toBeGreaterThan(0);
    expect(d.items.length).toBeLessThanOrEqual(3);
    for (const it of d.items) {
      expect(it.placeholder).toBe(true);
      expect(it.pricePaise.value).toBeNull();
      expect(it.name.source).toBe("placeholder");
      expect(it.name.value).toMatch(/^\[Sample\] /);
    }
    expect(d.profile.phone.value).toBe("+919999967890");
    expect(d.profile.languages).toEqual(["hi"]);
    const qs = openQuestions(d);
    expect(qs.some((q) => q.path === "items" && q.severity === "missing")).toBe(true);
    expect(qs.filter((q) => q.severity === "placeholder").length).toBeGreaterThanOrEqual(3);
  });

  it("no name → null name and a missing question, not a made-up name", () => {
    const d = extractionToDraft(clothingFromChatText);
    expect(d.profile.name.value).toBeNull();
    expect(openQuestions(d)[0]).toMatchObject({ path: "profile.name", severity: "missing" });
  });

  it("an invalid phone becomes null with a question", () => {
    const d = extractionToDraft(clothingFromChatText);
    expect(d.profile.phone.value).toBeNull();
    expect(openQuestions(d)).toContainEqual(expect.objectContaining({ path: "profile.phone", severity: "missing" }));
  });

  it("caps items at MAX_DRAFT_ITEMS and notes the rest", () => {
    const ex: Extraction = {
      ...visitingCardOnly,
      items: randomNames(MAX_DRAFT_ITEMS + 5).map((n) => item(n, 1000)),
    };
    const d = extractionToDraft(ex);
    expect(d.items.length).toBe(MAX_DRAFT_ITEMS);
    expect(d.notes.some((n) => /left out/.test(n))).toBe(true);
  });

  it("drops a price that is not whole paise rather than repairing it", () => {
    const d = extractionToDraft({ ...visitingCardOnly, items: [item("Odd", 123.5), item("Neg", -5)] });
    expect(d.items.every((i) => i.pricePaise.value === null)).toBe(true);
  });
});

describe("openQuestions", () => {
  it("orders missing, then low confidence, then placeholder", () => {
    const qs = openQuestions(extractionToDraft(visitingCardOnly));
    const rank = { missing: 0, low_confidence: 1, placeholder: 2 } as const;
    const ranks = qs.map((q) => rank[q.severity]);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(qs.some((q) => q.severity === "low_confidence" && q.path === "profile.category")).toBe(true);
  });

  it("asks about a low-confidence price", () => {
    const d = extractionToDraft(homeBakeryFromProfile);
    const cookies = d.items.find((i) => i.name.value === "Choco Chip Cookies")!;
    expect(openQuestions(d)).toContainEqual(
      expect.objectContaining({ path: `items.${cookies.key}.pricePaise`, severity: "low_confidence" }),
    );
  });

  it("an item whose every option is priced is not missing a price", () => {
    const d = extractionToDraft(jewelleryFromProductPhotos);
    const choker = d.items.find((i) => i.name.value === "Kundan Choker Set")!;
    expect(openQuestions(d).some((q) => q.path === `items.${choker.key}.pricePaise`)).toBe(false);
  });
});

describe("mergeExtractionIntoDraft", () => {
  it("adds new items, dedupes, fills only empty profile fields, never overwrites user values", () => {
    const base = extractionToDraft(homeBakeryFromProfile);
    base.profile.area = { value: "Aundh, Pune", confidence: 1, source: "user" };
    const later: Extraction = {
      ...visitingCardOnly,
      business: {
        ...visitingCardOnly.business,
        name: f("Some Other Name", 0.99),
        area: f("Kothrud", 0.99),
        phone: f("9999911111", 0.9),
      },
      items: [item("Brownie Box", 99900), item("Fudge Cake Jar", 22000)],
    };
    const merged = mergeExtractionIntoDraft(base, later);
    expect(merged.profile.name.value).toBe("Crumb & Co. Home Bakery");
    expect(merged.profile.area.value).toBe("Aundh, Pune");
    expect(merged.profile.phone.value).toBe("+919999911111");
    expect(merged.items.filter((i) => i.name.value === "Brownie Box")).toHaveLength(1);
    expect(merged.items.find((i) => i.name.value === "Brownie Box")!.pricePaise.value).toBe(60000);
    const jar = merged.items.find((i) => i.name.value === "Fudge Cake Jar")!;
    expect(jar.key).toBe("i6");
    expect(merged.nextItemNo).toBe(7);
    // Input untouched.
    expect(base.items).toHaveLength(5);
  });

  it("real items replace placeholder items, and keys are not reused", () => {
    const card = extractionToDraft(visitingCardOnly);
    const merged = mergeExtractionIntoDraft(card, { ...visitingCardOnly, items: [item("Rajma Chawal", 18000)] });
    expect(merged.items).toHaveLength(1);
    expect(merged.items[0]!.placeholder).toBe(false);
    expect(merged.items[0]!.key).toBe(`i${card.nextItemNo}`);
  });
});

describe("draftSummary", () => {
  it("puts open questions first, masks phones, shows prices or 'price missing', fits one screen", () => {
    const d = extractionToDraft(homeBakeryFromProfile);
    const s = draftSummary(d, META);
    const lines = s.text.split("\n");
    expect(lines.length).toBeLessThanOrEqual(40);
    expect(lines[1]).toMatch(/^Needs an answer/);
    expect(s.text).not.toContain("9999912345");
    expect(s.text).toContain("ending 2345");
    expect(s.text).toContain("₹600.00");
    expect(s.text).toContain("price missing");
    expect(s.text).toContain("Menu (");
    expect(s.text).toContain(META.previewUrl);
    expect(s.storeName).toBe("Crumb & Co. Home Bakery");
    expect(s.itemCount).toBe(5);
    expect(s.itemsWithoutPrice).toBe(2);
    expect(s.expiresAt).toBe("2026-12-11T10:00:00.000Z");
    expect(s.openQuestions.length).toBeGreaterThan(0);
  });

  it("uses product wording for a product store", () => {
    const s = draftSummary(extractionToDraft(jewelleryFromProductPhotos), META);
    expect(s.text).toContain("Products (");
    expect(s.text).not.toContain("Menu (");
  });

  it("stays within 40 lines with 100 items", () => {
    const ex: Extraction = {
      ...homeBakeryFromProfile,
      items: randomNames(100).map((n) => item(n, null)),
    };
    const s = draftSummary(extractionToDraft(ex), META);
    expect(s.text.split("\n").length).toBeLessThanOrEqual(40);
    expect(s.text).toMatch(/more/);
  });
});
