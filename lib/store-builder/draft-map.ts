/**
 * Extraction → StoreDraftData, open questions, summary text. Pure: no Prisma, no network.
 *
 * Rules (the contract in lib/store-builder/types.ts):
 * - A price is never invented: `pricePaise: null` stays null and becomes an open question.
 * - Gaps get clearly marked placeholders (source "placeholder"): a "[Sample] " tagline,
 *   up to three "[Sample] " items with NO price when nothing was read, the default colour.
 *   A missing name stays null: we never make one up.
 * - Values a revision set (source "user") are never overwritten by a later extraction.
 * - Everything read from an image or message is data; it is only ever shown as text.
 */
import { formatINR } from "@/lib/currency";
import { formatIstDateTime } from "@/lib/datetime";
import { DEMO_CATEGORIES, type DemoCategory, type DemoLanguage } from "@/lib/demo-store-schema";
import { normaliseInstagramHandle } from "@/lib/instagram";
import { cleanCategory, cleanDishName, FUZZY_MATCH_MIN, nameSimilarity } from "@/lib/parse-menu";
import { lastFourDigits, normaliseIndianMobile } from "@/lib/phone";
import { MAX_DRAFT_ITEMS, LOW_CONFIDENCE } from "@/lib/store-builder/constants";
import type {
  DraftItem,
  DraftSummary,
  DraftVariant,
  ExtractedItem,
  ExtractedVariant,
  Extraction,
  Field,
  FieldSource,
  OpenQuestion,
  StoreDraftData,
  StoreTheme,
} from "@/lib/store-builder/types";
import { DEMO_CATEGORY_KEYS } from "@/lib/store-builder/types";
import { normaliseStoreTagline, STORE_TAGLINE_MAX } from "@/lib/store-tagline";
import { STORE_THEME_LABELS, STORE_THEMES } from "@/lib/store-theme";
import { storeVocabulary, type StoreVocabulary } from "@/lib/store-vocabulary";

// ─── Shared helpers (also used by draft-patch.ts and commit-map.ts) ──

/** Same ceiling as the demo-store API and the voice menu builder: ₹1,00,000. */
export const DRAFT_MAX_PRICE_PAISE = 10_000_000;
export const ITEM_NAME_MAX = 80;
export const ITEM_DESCRIPTION_MAX = 200;
export const ITEM_UNIT_MAX = 16;
export const ITEM_CATEGORY_MAX = 40;
export const AREA_MAX = 120;
export const CUTOFF_HINT_MAX = 120;
export const PLACEHOLDER_PREFIX = "[Sample] ";

const INDIAN_MOBILE_E164 = /^\+91[6-9]\d{9}$/;

/** Any input → E.164 Indian mobile ("+919876543210"), or null when it is not one. */
export function toIndianMobile(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const e164 = normaliseIndianMobile(raw);
  return INDIAN_MOBILE_E164.test(e164) ? e164 : null;
}

/** A whole-paise price the store may carry, else null. */
export function validPrice(p: number | null | undefined): number | null {
  return typeof p === "number" && Number.isInteger(p) && p >= 1 && p <= DRAFT_MAX_PRICE_PAISE ? p : null;
}

/** Collapse whitespace, trim, cap; blank → null. */
export function cleanText(raw: string | null | undefined, max: number): string | null {
  if (raw == null) return null;
  const s = String(raw).replace(/\s+/g, " ").trim().slice(0, max).trim();
  return s === "" ? null : s;
}

export function field<T>(value: T | null, confidence: number, source: FieldSource): Field<T> {
  return { value, confidence: clampConfidence(confidence), source };
}

/** A value set by a revision. */
export function userField<T>(value: T | null): Field<T> {
  return { value, confidence: 1, source: "user" };
}

function clampConfidence(c: number): number {
  return Number.isFinite(c) ? Math.min(1, Math.max(0, c)) : 0;
}

/** An unknown optional value. `inferred` + 0 marks "nothing was read" (vs a rejected read, see below). */
function unknownField<T>(): Field<T> {
  return { value: null, confidence: 0, source: "inferred" };
}

/** A value read from the input but refused (e.g. not an Indian mobile): null, confidence 0, source kept. */
function rejectedField<T>(src: Field<unknown>): Field<T> {
  return { value: null, confidence: 0, source: src.source === "inferred" || src.source === "placeholder" ? "text" : src.source };
}

function isRejected(f: Field<unknown>): boolean {
  return f.value === null && (f.source === "text" || f.source === "image");
}

/** Store wording for a category (null → kitchen, the app's default). */
export function vocabularyFor(category: DemoCategory | null): StoreVocabulary {
  return storeVocabulary(category ? DEMO_CATEGORIES[category] : null);
}

/** "home_bakery" → "Home bakery". */
export function categoryLabel(category: DemoCategory): string {
  const s = category.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Whether the item can be sold as is: its own price, or every size priced. */
export function itemHasPrice(item: Pick<DraftItem, "pricePaise" | "variants">): boolean {
  if (item.pricePaise.value !== null) return true;
  return item.variants.length > 0 && item.variants.every((v) => v.pricePaise !== null);
}

function nameKey(name: string): string {
  return name.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Index of an existing item with the same (or ≥ 0.85 similar) name, else -1. */
export function findSimilarItem(items: DraftItem[], name: string): number {
  const key = nameKey(name);
  const exact = items.findIndex((it) => it.name.value !== null && nameKey(it.name.value) === key);
  if (exact >= 0) return exact;
  let best = -1;
  let bestScore = 0;
  items.forEach((it, i) => {
    if (it.name.value === null) return;
    const s = nameSimilarity(name, it.name.value);
    if (s >= FUZZY_MATCH_MIN && s > bestScore) {
      best = i;
      bestScore = s;
    }
  });
  return best;
}

// ─── Placeholders ───────────────────────────────────────────────────

const SAMPLE_TAGLINES: Partial<Record<DemoCategory, string>> = {
  home_bakery: "Fresh home bakes, made to order",
  home_kitchen: "Home-cooked meals, made fresh every day",
  cloud_kitchen: "Freshly cooked food, ordered online",
  cafe: "Coffee, snacks and good company",
  sweets: "Traditional sweets, made with care",
  catering: "Home-style food for every occasion",
  street_food: "Street food favourites, made fresh",
  jewellery_accessories: "Handpicked jewellery and accessories",
  clothing: "Handpicked clothing, made to love",
  wellness: "Natural wellness products, made with care",
  crafts_decor: "Handmade crafts and decor",
  kirana: "Daily essentials, delivered close to home",
};
const SAMPLE_TAGLINE_DEFAULT = "Made with care, order ahead";

const SAMPLE_ITEMS: Partial<Record<DemoCategory, string[]>> = {
  home_bakery: ["Chocolate Brownies", "Banana Bread", "Cupcakes"],
  home_kitchen: ["Veg Thali", "Dal Rice", "Paneer Curry"],
  cloud_kitchen: ["Veg Biryani", "Paneer Butter Masala", "Butter Naan"],
  cafe: ["Cold Coffee", "Veg Sandwich", "Chocolate Muffin"],
  sweets: ["Kaju Katli", "Besan Ladoo", "Gulab Jamun"],
  catering: ["Party Veg Platter", "Mini Thali", "Dessert Box"],
  street_food: ["Pani Puri", "Vada Pav", "Masala Corn"],
  jewellery_accessories: ["Oxidised Earrings", "Beaded Bracelet", "Pendant Necklace"],
  clothing: ["Cotton Kurti", "Printed Dupatta", "Palazzo Pants"],
  wellness: ["Herbal Face Oil", "Tulsi Tea", "Bath Salt"],
  crafts_decor: ["Hand-painted Diya", "Macrame Wall Hanging", "Scented Candle"],
  kirana: ["Atta 5 kg", "Toor Dal 1 kg", "Sunflower Oil 1 L"],
};
const SAMPLE_ITEMS_DEFAULT = ["Bestseller", "Seasonal Special", "Gift Box"];

function sampleTagline(category: DemoCategory | null): string {
  return `${PLACEHOLDER_PREFIX}${(category && SAMPLE_TAGLINES[category]) || SAMPLE_TAGLINE_DEFAULT}`;
}

function placeholderItems(category: DemoCategory | null, startNo: number): DraftItem[] {
  const names = (category && SAMPLE_ITEMS[category]) || SAMPLE_ITEMS_DEFAULT;
  return names.slice(0, 3).map((n, i) => ({
    key: `i${startNo + i}`,
    name: field(`${PLACEHOLDER_PREFIX}${n}`, 0, "placeholder"),
    description: unknownField<string>(),
    pricePaise: unknownField<number>(),
    unit: unknownField<string>(),
    category: unknownField<string>(),
    variants: [],
    imageId: null,
    placeholder: true,
  }));
}

function placeholderTheme(): Field<StoreTheme> {
  return field<StoreTheme>("orange", 0, "placeholder");
}

// ─── Theme from brand colours ───────────────────────────────────────

/** Representative hue of each store colour (app/globals.css). */
const THEME_HUES: Record<StoreTheme, number> = { red: 0, orange: 25, amber: 45, green: 140, blue: 215, purple: 275 };

function hexToHsl(hex: string): { h: number; s: number; l: number } | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return { h, s, l };
}

/** The store colour nearest a "#rrggbb" by hue, or null for greys, near-black and near-white. */
export function nearestTheme(hex: string): StoreTheme | null {
  const hsl = hexToHsl(hex);
  if (!hsl || hsl.s < 0.2 || hsl.l < 0.1 || hsl.l > 0.92) return null;
  let best: StoreTheme | null = null;
  let bestDist = Infinity;
  for (const t of STORE_THEMES) {
    const raw = Math.abs(hsl.h - THEME_HUES[t]);
    const dist = Math.min(raw, 360 - raw);
    if (dist < bestDist) {
      best = t;
      bestDist = dist;
    }
  }
  return best;
}

function themeFromColours(colours: Field<string>[]): Field<StoreTheme> {
  const sorted = [...colours].filter((c) => c.value).sort((a, b) => b.confidence - a.confidence);
  for (const c of sorted) {
    const t = nearestTheme(c.value!);
    if (t) return field(t, Math.min(0.6, clampConfidence(c.confidence)), "inferred");
  }
  return placeholderTheme();
}

function validColours(colours: Field<string>[]): string[] {
  const out: string[] = [];
  for (const c of colours) {
    const v = c.value?.trim().toLowerCase();
    if (v && /^#[0-9a-f]{6}$/.test(v) && !out.includes(v)) out.push(v);
  }
  return out;
}

// ─── Mapping ────────────────────────────────────────────────────────

function textField(src: Field<string>, max: number): Field<string> {
  const v = cleanText(src.value, max);
  return v === null ? unknownField() : field(v, src.confidence, src.source);
}

function phoneField(src: Field<string>): Field<string> {
  if (!src.value || !src.value.trim()) return unknownField();
  const e164 = toIndianMobile(src.value);
  return e164 ? field(e164, src.confidence, src.source) : rejectedField(src);
}

function instagramField(src: Field<string>): Field<string> {
  if (!src.value || !src.value.trim()) return unknownField();
  const h = normaliseInstagramHandle(src.value);
  return h ? field(h, src.confidence, src.source) : rejectedField(src);
}

function categoryField(src: Field<DemoCategory>): Field<DemoCategory> {
  return src.value && (DEMO_CATEGORY_KEYS as string[]).includes(src.value)
    ? field(src.value, src.confidence, src.source)
    : unknownField();
}

function cutoffField(hints: Field<string>[]): Field<string> {
  const best = [...hints].filter((h) => cleanText(h.value, CUTOFF_HINT_MAX)).sort((a, b) => b.confidence - a.confidence)[0];
  return best ? textField(best, CUTOFF_HINT_MAX) : unknownField();
}

type MappedProfile = Omit<StoreDraftData["profile"], "languages" | "fulfilment"> & { languageHint: DemoLanguage | null };

/** The extraction's profile, normalised, with NO placeholders (callers add them). */
function mapProfile(ex: Extraction): MappedProfile {
  const b = ex.business;
  const tagline = normaliseStoreTagline(b.tagline.value);
  return {
    name: textField(b.name, 113),
    category: categoryField(b.category),
    tagline:
      tagline && tagline.length >= 2
        ? field(tagline.slice(0, STORE_TAGLINE_MAX).trim(), b.tagline.confidence, b.tagline.source)
        : unknownField(),
    area: textField(b.area, AREA_MAX),
    phone: phoneField(b.phone),
    instagram: instagramField(b.instagram),
    whatsapp: phoneField(b.whatsapp),
    theme: themeFromColours(ex.brandColours),
    cutoffHint: cutoffField(ex.cutoffHints),
    languageHint: b.languageHint.value ?? null,
  };
}

function mapVariants(vs: ExtractedVariant[]): DraftVariant[] {
  const out: DraftVariant[] = [];
  for (const v of vs ?? []) {
    const label = cleanText(v.label, 40);
    if (!label || out.some((o) => o.label.toLowerCase() === label.toLowerCase())) continue;
    out.push({ label, pricePaise: validPrice(v.pricePaise) });
    if (out.length >= 20) break;
  }
  return out;
}

/** One extracted item → a draft item without a key, or null when it has no usable name. */
function mapItem(it: ExtractedItem): Omit<DraftItem, "key"> | null {
  const name = it.name.value ? cleanDishName(it.name.value) : "";
  if (!name) return null;
  const price = validPrice(it.pricePaise.value);
  const category = cleanCategory(it.category.value ?? undefined)?.slice(0, ITEM_CATEGORY_MAX).trim() || null;
  return {
    name: field(name, it.name.confidence, it.name.source),
    description: textField(it.description, ITEM_DESCRIPTION_MAX),
    // Never guessed: a price that isn't valid whole paise is dropped, not repaired.
    pricePaise: price === null ? unknownField() : field(price, it.pricePaise.confidence, it.pricePaise.source),
    unit: textField(it.unit, ITEM_UNIT_MAX),
    category: category === null ? unknownField() : field(category, it.category.confidence, it.category.source),
    variants: mapVariants(it.variants),
    imageId: null,
    placeholder: false,
  };
}

/** Fill the empty fields of `into` from `from` (user-set values are never touched). */
function fillItem(into: DraftItem, from: Omit<DraftItem, "key">): void {
  const keys = ["description", "pricePaise", "unit", "category"] as const;
  for (const k of keys) {
    const cur = into[k] as Field<unknown>;
    const next = from[k] as Field<unknown>;
    if (cur.source !== "user" && cur.value === null && next.value !== null) {
      (into as Record<string, unknown>)[k] = next;
    }
  }
  for (const v of from.variants) {
    const same = into.variants.find((o) => o.label.toLowerCase() === v.label.toLowerCase());
    if (!same) {
      if (into.variants.length < 20) into.variants.push({ ...v });
    } else if (same.pricePaise === null && v.pricePaise !== null) {
      same.pricePaise = v.pricePaise;
    }
  }
}

/** Adds extracted items to `items` (deduped by name ≥ 0.85, capped). Returns the next item number and notes. */
function addItems(
  items: DraftItem[],
  extracted: ExtractedItem[],
  nextNo: number,
): { nextItemNo: number; notes: string[] } {
  let dropped = 0;
  for (const raw of extracted) {
    const mapped = mapItem(raw);
    if (!mapped) continue;
    const dup = findSimilarItem(items, mapped.name.value!);
    if (dup >= 0) {
      fillItem(items[dup]!, mapped);
      continue;
    }
    if (items.length >= MAX_DRAFT_ITEMS) {
      dropped++;
      continue;
    }
    items.push({ ...mapped, key: `i${nextNo}` });
    nextNo++;
  }
  const notes = dropped > 0 ? [`${dropped} more items were left out: a draft holds at most ${MAX_DRAFT_ITEMS}.`] : [];
  return { nextItemNo: nextNo, notes };
}

function imageNotes(ex: Extraction): string[] {
  return (ex.images ?? [])
    .filter((im) => !im.usable)
    .map((im) => `Image ${im.index + 1} could not be used${im.reason ? `: ${cleanText(im.reason, 160)}` : "."}`);
}

function modelNotes(ex: Extraction): string[] {
  return (ex.notes ?? []).map((n) => cleanText(n, 200)).filter((n): n is string => n !== null);
}

function uniq(xs: string[]): string[] {
  return [...new Set(xs)];
}

/** A fresh draft from one extraction. Never invents prices; fills gaps with marked placeholders. */
export function extractionToDraft(ex: Extraction): StoreDraftData {
  const p = mapProfile(ex);
  const items: DraftItem[] = [];
  const added = addItems(items, ex.items ?? [], 1);
  let nextItemNo = added.nextItemNo;
  if (items.length === 0) {
    items.push(...placeholderItems(p.category.value, nextItemNo));
    nextItemNo += items.length;
  }
  return {
    schemaVersion: 1,
    profile: {
      name: p.name,
      category: p.category,
      tagline: p.tagline.value !== null ? p.tagline : field(sampleTagline(p.category.value), 0, "placeholder"),
      area: p.area,
      phone: p.phone,
      instagram: p.instagram,
      whatsapp: p.whatsapp,
      languages: [p.languageHint ?? "en"],
      fulfilment: "pickup",
      theme: p.theme,
      cutoffHint: p.cutoffHint,
    },
    items,
    nextItemNo,
    brandColours: validColours(ex.brandColours ?? []),
    logoImageId: null,
    bannerImageId: null,
    crops: [...(ex.crops ?? [])],
    notes: uniq([...modelNotes(ex), ...imageNotes(ex), ...added.notes]),
  };
}

/** May an extraction fill this field? Only when it is empty or our own filler. */
function fillable(f: Field<unknown>): boolean {
  return f.source !== "user" && (f.value === null || f.source === "placeholder");
}

/** add_products / a later image: merge an extraction's items (and only empty profile fields) into a draft. */
export function mergeExtractionIntoDraft(draft: StoreDraftData, ex: Extraction): StoreDraftData {
  const out = structuredClone(draft);
  const p = mapProfile(ex);
  const prof = out.profile;
  const keys = ["name", "category", "tagline", "area", "phone", "instagram", "whatsapp", "cutoffHint", "theme"] as const;
  for (const k of keys) {
    const next = p[k] as Field<unknown>;
    if (next.value !== null && next.source !== "placeholder" && fillable(prof[k] as Field<unknown>)) {
      (prof as Record<string, unknown>)[k] = next;
    }
  }
  // A sample tagline follows a category that arrived later.
  if (prof.tagline.source === "placeholder") {
    prof.tagline = field(sampleTagline(prof.category.value), 0, "placeholder");
  }

  // Real items arriving replace the untouched filler examples (whose keys are not reused).
  const fillers = out.items.filter((it) => it.placeholder);
  const realItems = out.items.filter((it) => !it.placeholder);
  const added = addItems(realItems, ex.items ?? [], out.nextItemNo);
  out.nextItemNo = added.nextItemNo;
  out.items = realItems.length > 0 ? realItems : fillers;
  out.brandColours = uniq([...out.brandColours, ...validColours(ex.brandColours ?? [])]);
  out.crops = [...out.crops, ...(ex.crops ?? [])];
  out.notes = uniq([...out.notes, ...modelNotes(ex), ...imageNotes(ex), ...added.notes]);
  return out;
}

// ─── Open questions ─────────────────────────────────────────────────

function itemLabel(it: DraftItem): string {
  return it.name.value ? `"${it.name.value}"` : `item ${it.key}`;
}

function isLow(f: Field<unknown>): boolean {
  return f.value !== null && f.source !== "user" && f.source !== "placeholder" && f.confidence < LOW_CONFIDENCE;
}

/** Missing first, then low confidence, then placeholders. */
export function openQuestions(draft: StoreDraftData): OpenQuestion[] {
  const missing: OpenQuestion[] = [];
  const low: OpenQuestion[] = [];
  const filler: OpenQuestion[] = [];
  const prof = draft.profile;
  const vocab = vocabularyFor(prof.category.value);

  if (prof.name.value === null) {
    missing.push({ path: "profile.name", severity: "missing", question: "What is the store called?" });
  }
  if (prof.category.value === null) {
    missing.push({
      path: "profile.category",
      severity: "missing",
      question: "What kind of store is it (for example home bakery, home kitchen, clothing or jewellery)?",
    });
  }
  const contacts = [
    ["phone", "phone number"],
    ["whatsapp", "WhatsApp number"],
  ] as const;
  for (const [k, label] of contacts) {
    if (isRejected(prof[k])) {
      missing.push({
        path: `profile.${k}`,
        severity: "missing",
        question: `The ${label} we read is not a 10-digit Indian mobile number. What is the right one?`,
      });
    }
  }
  if (isRejected(prof.instagram)) {
    missing.push({
      path: "profile.instagram",
      severity: "missing",
      question: "The Instagram username we read is not valid. What is the right one?",
    });
  }
  const real = draft.items.filter((it) => !it.placeholder);
  if (real.length === 0) {
    missing.push({
      path: "items",
      severity: "missing",
      question: `Which ${vocab.items} do you sell, and at what price?`,
    });
  }
  for (const it of real) {
    if (it.name.value === null) {
      missing.push({ path: `items.${it.key}.name`, severity: "missing", question: `What is ${it.key} called?` });
    }
    if (!itemHasPrice(it)) {
      const unpriced = it.variants.filter((v) => v.pricePaise === null).map((v) => v.label);
      const sizes = it.pricePaise.value === null && unpriced.length > 0 ? ` (or the price of each option: ${unpriced.join(", ")})` : "";
      missing.push({
        path: `items.${it.key}.pricePaise`,
        severity: "missing",
        question: `What is the price of ${itemLabel(it)}${sizes}?`,
      });
    }
  }

  const profileLow: [keyof StoreDraftData["profile"], string][] = [
    ["name", "Is the store name right"],
    ["category", "Is the kind of store right"],
    ["tagline", "Is the tagline right"],
    ["area", "Is the area right"],
    ["phone", "Is the phone number right"],
    ["whatsapp", "Is the WhatsApp number right"],
    ["instagram", "Is the Instagram username right"],
    ["cutoffHint", "Is the order cut-off right"],
    ["theme", "Is the store colour right"],
  ];
  for (const [k, q] of profileLow) {
    const f = prof[k] as Field<unknown>;
    if (isLow(f)) {
      low.push({ path: `profile.${k}`, severity: "low_confidence", question: `${q}: ${lowValueText(k, f.value)}?` });
    }
  }
  for (const it of real) {
    if (isLow(it.name)) {
      low.push({ path: `items.${it.key}.name`, severity: "low_confidence", question: `Is ${itemLabel(it)} spelled right?` });
    }
    if (isLow(it.pricePaise)) {
      low.push({
        path: `items.${it.key}.pricePaise`,
        severity: "low_confidence",
        question: `Is ${formatINR(it.pricePaise.value!)} the right price for ${itemLabel(it)}?`,
      });
    }
  }

  if (prof.tagline.source === "placeholder") {
    filler.push({
      path: "profile.tagline",
      severity: "placeholder",
      question: "The tagline is a sample. What one line describes the store?",
    });
  }
  if (prof.theme.source === "placeholder") {
    filler.push({
      path: "profile.theme",
      severity: "placeholder",
      question: "The store colour is the default (saffron). Keep it, or pick green, amber, red, blue or purple?",
    });
  }
  for (const it of draft.items.filter((i) => i.placeholder)) {
    filler.push({
      path: `items.${it.key}`,
      severity: "placeholder",
      question: `${itemLabel(it)} is an example ${vocab.item}. Replace it with a real one and its price, or remove it.`,
    });
  }
  return [...missing, ...low, ...filler];
}

/** Low-confidence values as shown in a question; phones only by their last 4 digits. */
function lowValueText(k: keyof StoreDraftData["profile"], v: unknown): string {
  if (k === "phone" || k === "whatsapp") return `the number ending ${lastFourDigits(String(v))}`;
  if (k === "instagram") return `@${String(v)}`;
  if (k === "category") return categoryLabel(v as DemoCategory);
  if (k === "theme") return STORE_THEME_LABELS[v as StoreTheme] ?? String(v);
  return `"${String(v)}"`;
}

// ─── Summary ────────────────────────────────────────────────────────

const SUMMARY_MAX_LINES = 40;
const SUMMARY_MAX_QUESTIONS = 10;
const SUMMARY_MAX_NOTES = 3;

function priceText(p: number | null): string {
  return p === null ? "price missing" : formatINR(p);
}

function itemLine(it: DraftItem): string {
  const name = it.name.value ?? `(no name, ${it.key})`;
  const unit = it.unit.value ? ` / ${it.unit.value}` : "";
  let line = `- ${it.key} ${name}: `;
  if (it.placeholder) {
    line += "example only, no price";
  } else if (it.variants.length > 0) {
    const parts = it.variants.map((v) => `${v.label} ${priceText(v.pricePaise ?? it.pricePaise.value)}`);
    line += parts.join(", ");
  } else {
    line += priceText(it.pricePaise.value) + (it.pricePaise.value !== null ? unit : "");
  }
  if (it.priceAssumed) line += " (assumed, shown as Sample price)";
  return line.length > 110 ? `${line.slice(0, 107)}...` : line;
}

/** The one-screen summary. */
export function draftSummary(
  draft: StoreDraftData,
  meta: { draftId: string; revision: number; status: DraftSummary["status"]; previewUrl: string | null; expiresAt: Date },
): DraftSummary {
  const questions = openQuestions(draft);
  const prof = draft.profile;
  const vocab = vocabularyFor(prof.category.value);
  const real = draft.items.filter((it) => !it.placeholder);
  const withoutPrice = real.filter((it) => !itemHasPrice(it)).length;

  const head: string[] = [`Store draft ${meta.draftId} (revision ${meta.revision}, ${meta.status})`];
  if (questions.length > 0) {
    head.push(`Needs an answer (${questions.length}):`);
    for (const q of questions.slice(0, SUMMARY_MAX_QUESTIONS)) head.push(`- ${q.question}`);
    if (questions.length > SUMMARY_MAX_QUESTIONS) head.push(`- ...and ${questions.length - SUMMARY_MAX_QUESTIONS} more`);
  } else {
    head.push("Nothing left to answer.");
  }
  if (draft.notes.length > 0) {
    head.push("Notes:");
    for (const n of draft.notes.slice(0, SUMMARY_MAX_NOTES)) head.push(`- ${n}`);
  }

  head.push(`Store: ${prof.name.value ?? "(no name yet)"}`);
  head.push(`Kind: ${prof.category.value ? categoryLabel(prof.category.value) : "(not set)"}`);
  if (prof.tagline.value) head.push(`Tagline: ${prof.tagline.value}`);
  if (prof.area.value) head.push(`Area: ${prof.area.value}`);
  const contact: string[] = [];
  if (prof.phone.value) contact.push(`phone ending ${lastFourDigits(prof.phone.value)}`);
  if (prof.whatsapp.value) contact.push(`WhatsApp ending ${lastFourDigits(prof.whatsapp.value)}`);
  if (prof.instagram.value) contact.push(`Instagram @${prof.instagram.value}`);
  if (contact.length > 0) head.push(`Contact: ${contact.join(", ")}`);
  const colour = prof.theme.value ? STORE_THEME_LABELS[prof.theme.value] : "Saffron";
  head.push(`Orders: ${prof.fulfilment} · Languages: ${prof.languages.join(", ")} · Colour: ${colour}`);
  if (prof.cutoffHint.value) head.push(`Cut-off: ${prof.cutoffHint.value}`);

  const tail: string[] = [];
  if (meta.previewUrl) tail.push(`Preview: ${meta.previewUrl}`);
  tail.push(`Draft expires ${formatIstDateTime(meta.expiresAt)} IST`);

  const itemsHeader = `${vocab.catalogueTitle} (${real.length} ${real.length === 1 ? vocab.item : vocab.items}${withoutPrice > 0 ? `, ${withoutPrice} without a price` : ""}):`;
  const budget = Math.max(1, SUMMARY_MAX_LINES - head.length - tail.length - 1);
  const itemLines = draft.items.map(itemLine);
  const shown = itemLines.length > budget ? [...itemLines.slice(0, budget - 1), `- ...and ${itemLines.length - budget + 1} more`] : itemLines;

  const text = [...head, itemsHeader, ...shown, ...tail].slice(0, SUMMARY_MAX_LINES).join("\n");
  return {
    draftId: meta.draftId,
    revision: meta.revision,
    status: meta.status,
    storeName: prof.name.value,
    category: prof.category.value,
    openQuestions: questions,
    itemCount: real.length,
    itemsWithoutPrice: withoutPrice,
    text,
    previewUrl: meta.previewUrl,
    expiresAt: meta.expiresAt.toISOString(),
  };
}
