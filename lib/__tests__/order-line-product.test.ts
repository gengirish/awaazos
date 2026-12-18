import { describe, expect, it } from "vitest";

import { orderLineProduct, photoThumbUrl, type OrderLineProductRow } from "@/lib/order-line-product";

const item = (over: Partial<OrderLineProductRow> = {}): OrderLineProductRow => ({
  imageUrl: "https://x.public.blob.vercel-storage.com/cover.webp",
  emoji: "💍",
  category: "Bracelet",
  description: "Gold-tone, adjustable",
  images: [{ url: "https://x.public.blob.vercel-storage.com/red.webp" }, { url: "https://x.public.blob.vercel-storage.com/blue.webp" }],
  ...over,
});

describe("orderLineProduct", () => {
  it("is null once the item is gone (rule 3)", () => {
    expect(orderLineProduct(null, null)).toBeNull();
    expect(orderLineProduct(undefined, undefined)).toBeNull();
  });

  it("shows the cover first and lists every photo, cover first", () => {
    const p = orderLineProduct(item(), null)!;
    expect(p.photoUrl).toBe("https://x.public.blob.vercel-storage.com/cover.webp");
    expect(p.photos).toEqual([
      "https://x.public.blob.vercel-storage.com/cover.webp",
      "https://x.public.blob.vercel-storage.com/red.webp",
      "https://x.public.blob.vercel-storage.com/blue.webp",
    ]);
    expect(p.sizeLabel).toBeNull();
    expect(p.category).toBe("Bracelet");
    expect(p.description).toBe("Gold-tone, adjustable");
  });

  it("shows the colour's own photo first when the line names one (rule 1)", () => {
    const p = orderLineProduct(item(), { label: "Blue", imageUrl: "https://x.public.blob.vercel-storage.com/blue.webp" })!;
    expect(p.photoUrl).toBe("https://x.public.blob.vercel-storage.com/blue.webp");
    expect(p.sizeLabel).toBe("Blue");
  });

  it("ignores a colour photo the item no longer has", () => {
    const p = orderLineProduct(item(), { label: "Green", imageUrl: "https://x.public.blob.vercel-storage.com/gone.webp" })!;
    expect(p.photoUrl).toBe("https://x.public.blob.vercel-storage.com/cover.webp");
  });

  it("has no photo without a cover, and blank text reads as none", () => {
    const p = orderLineProduct(item({ imageUrl: null, images: [], category: "  ", description: "" }), null)!;
    expect(p.photoUrl).toBeNull();
    expect(p.photos).toEqual([]);
    expect(p.category).toBeNull();
    expect(p.description).toBeNull();
    expect(p.emoji).toBe("💍");
  });
});

describe("photoThumbUrl", () => {
  it("asks the image optimizer for a small copy", () => {
    expect(photoThumbUrl("https://x.public.blob.vercel-storage.com/a b.webp")).toBe(
      "/_next/image?url=https%3A%2F%2Fx.public.blob.vercel-storage.com%2Fa%20b.webp&w=96&q=75",
    );
    expect(photoThumbUrl("/food/bread.webp", 48)).toBe("/_next/image?url=%2Ffood%2Fbread.webp&w=48&q=75");
  });
});
