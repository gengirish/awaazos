/**
 * Sample Extraction objects (what lib/store-builder/extract.ts returns after validation),
 * shared by the store-builder tests. Phones are reserved-looking fakes (+9199999xxxxx).
 * No real seller: names, handles and numbers are invented.
 */
import type { ExtractedItem, Extraction, Field, FieldSource } from "@/lib/store-builder/types";

export function f<T>(value: T | null, confidence = 0.9, source: FieldSource = "image"): Field<T> {
  return { value, confidence: value === null ? 0 : confidence, source };
}

const none = <T>(): Field<T> => ({ value: null, confidence: 0, source: "image" });

export function item(
  name: string,
  pricePaise: number | null,
  extra: Partial<Omit<ExtractedItem, "name" | "pricePaise">> & { priceConfidence?: number; nameConfidence?: number } = {},
): ExtractedItem {
  const { priceConfidence, nameConfidence, ...rest } = extra;
  return {
    name: f(name, nameConfidence ?? 0.9),
    description: none(),
    pricePaise: f(pricePaise, priceConfidence ?? 0.9),
    unit: none(),
    category: none(),
    variants: [],
    sourceImageIndex: 0,
    ...rest,
  };
}

/** Home bakery read from an Instagram profile screenshot: bio, highlights, a price list post. Some prices missing. */
export const homeBakeryFromProfile: Extraction = {
  business: {
    name: f("Crumb & Co. Home Bakery", 0.95),
    category: f("home_bakery", 0.9, "inferred"),
    tagline: f("Small-batch bakes from a Pune kitchen", 0.85),
    area: f("Baner, Pune", 0.8),
    phone: none(),
    instagram: f("@Crumb.and.co_pune", 0.95),
    whatsapp: f("+91 99999 12345", 0.85),
    languageHint: f("en", 0.7, "inferred"),
  },
  items: [
    item("Brownie Box", 60000, { unit: f("box of 6"), category: f("Bakes") }),
    item("Banana Walnut Loaf", 45000, { unit: f("piece"), category: f("Loaves") }),
    item("Chocolate Truffle Cake", null, {
      unit: f("kg"),
      category: f("Cakes"),
      description: f("Dark chocolate ganache, eggless on request", 0.7),
    }),
    item("Choco Chip Cookies", 35000, { unit: f("box of 12"), category: f("Bakes"), priceConfidence: 0.4 }),
    // The same post read twice (story highlight + grid): must dedupe.
    item("brownie box", null, { category: f("Bakes") }),
    item("Lemon Tea Cake", null, { category: f("Loaves") }),
  ],
  cutoffHints: [f("Order by Thursday 8 pm for weekend delivery", 0.8)],
  brandColours: [f("#7b3f00", 0.7), f("#f5e6d3", 0.5)],
  crops: [{ imageIndex: 0, kind: "logo", box: { x: 0.05, y: 0.05, w: 0.2, h: 0.12 }, itemName: null }],
  images: [{ index: 0, usable: true, kind: "profile_screenshot", reason: null }],
  notes: ["The cake price is written as 'DM for price'."],
};

/** Jewellery and accessories products read from product photos with price tags; sizes/finishes as variants. */
export const jewelleryFromProductPhotos: Extraction = {
  business: {
    name: f("Tara Silver Studio", 0.8),
    category: f("jewellery_accessories", 0.85, "inferred"),
    tagline: none(),
    area: f("Jayanagar, Bengaluru", 0.6),
    phone: f("9999954321", 0.8),
    instagram: f("instagram.com/tara.silver.studio", 0.9),
    whatsapp: none(),
    languageHint: none(),
  },
  items: [
    item("Oxidised Jhumka Earrings", 89900, {
      category: f("Earrings"),
      variants: [
        { label: "Small", pricePaise: 79900 },
        { label: "Large", pricePaise: null },
      ],
      sourceImageIndex: 0,
    }),
    item("Silver Toe Rings (pair)", 49900, { category: f("Rings"), sourceImageIndex: 1 }),
    item("Kundan Choker Set", null, {
      category: f("Necklaces"),
      variants: [
        { label: "Gold finish", pricePaise: 249900 },
        { label: "Silver finish", pricePaise: 229900 },
      ],
      sourceImageIndex: 2,
    }),
    item("Beaded Anklet", null, { category: f("Anklets"), sourceImageIndex: 3 }),
    item("Pearl Drop Earrings", 64900, {
      category: f("Earrings"),
      // A UPI id in a caption must never reach the store.
      description: f("Pay to tara.silver@okaxis before dispatch", 0.6),
      sourceImageIndex: 4,
    }),
  ],
  cutoffHints: [],
  brandColours: [f("#2a6fdb", 0.5)],
  crops: [
    { imageIndex: 0, kind: "product", box: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 }, itemName: "Oxidised Jhumka Earrings" },
  ],
  images: [
    { index: 0, usable: true, kind: "product_photo", reason: null },
    { index: 1, usable: true, kind: "product_photo", reason: null },
    { index: 2, usable: true, kind: "product_photo", reason: null },
    { index: 3, usable: true, kind: "product_photo", reason: null },
    { index: 4, usable: true, kind: "product_photo", reason: null },
    { index: 5, usable: false, kind: "unreadable", reason: "too blurry to read" },
  ],
  notes: [],
};

/** A visiting card: a name, a number, nothing to sell. */
export const visitingCardOnly: Extraction = {
  business: {
    name: f("Meera's Kitchen", 0.7),
    category: f("home_kitchen", 0.5, "inferred"),
    tagline: none(),
    area: none(),
    phone: f("+91-99999-67890", 0.9),
    instagram: none(),
    whatsapp: none(),
    languageHint: f("hi", 0.4, "inferred"),
  },
  items: [],
  cutoffHints: [],
  brandColours: [],
  crops: [],
  images: [{ index: 0, usable: true, kind: "visiting_card", reason: null }],
  notes: ["Only a name and phone number were on the card."],
};

/** Clothing from a text message: a bad phone number, sizes, no name. */
export const clothingFromChatText: Extraction = {
  business: {
    name: none(),
    category: f("clothing", 0.8, "text"),
    tagline: none(),
    area: f("Kochi", 0.9, "text"),
    phone: f("12345", 0.9, "text"),
    instagram: none(),
    whatsapp: none(),
    languageHint: none(),
  },
  items: [
    {
      ...item("Cotton Kurti", 79900, { category: f("Kurtis", 0.9, "text") }),
      variants: [
        { label: "S", pricePaise: null },
        { label: "M", pricePaise: null },
        { label: "L", pricePaise: 84900 },
      ],
    },
  ],
  cutoffHints: [],
  brandColours: [],
  crops: [],
  images: [],
  notes: [],
};

export const SAMPLE_EXTRACTIONS = { homeBakeryFromProfile, jewelleryFromProductPhotos, visitingCardOnly, clothingFromChatText };
