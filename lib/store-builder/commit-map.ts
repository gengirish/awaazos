/**
 * StoreDraftData → the createDemoStore input. Pure.
 *
 * - Items with no price, and filler examples, are left out and listed in `skipped`.
 * - Sizes/options become separate items "Name (Label)", each with its own price (an
 *   option with no price uses the item's; neither → left out).
 * - Names are unique case-insensitive (createDemoStore refuses duplicates).
 * - Placeholder values (the "[Sample] " tagline, the default colour) never reach the store.
 * - Any text that looks like a UPI id (findForbiddenPaymentField) is blanked; a store
 *   or item NAME that does is refused, since a name can't be blank.
 * - The result is parsed with demoStoreCreateSchema; no sample orders.
 */
import {
  DEMO_NAME_SUFFIX,
  demoStoreCreateSchema,
  findForbiddenPaymentField,
  itemKey,
  type DemoStoreCreateInput,
} from "@/lib/demo-store-schema";
import { MAX_DRAFT_ITEMS, draftExternalRef } from "@/lib/store-builder/constants";
import {
  AREA_MAX,
  ITEM_CATEGORY_MAX,
  ITEM_DESCRIPTION_MAX,
  ITEM_NAME_MAX,
  toIndianMobile,
  validPrice,
  vocabularyFor,
} from "@/lib/store-builder/draft-map";
import { sbError } from "@/lib/store-builder/errors";
import type { Field, StoreDraftData } from "@/lib/store-builder/types";
import { normaliseInstagramHandle } from "@/lib/instagram";
import { STORE_NAME_MAX } from "@/lib/store-name";
import { isValidStoreTagline, normaliseStoreTagline } from "@/lib/store-tagline";

export type CommitPlan = {
  input: DemoStoreCreateInput;
  /** Item names left out (no price, or placeholder), shown on the approval screen. */
  skipped: { key: string; name: string; reason: "no_price" | "placeholder" }[];
  /** StoreDraftImage ids to promote: logo, banner, and item photos keyed by item name. */
  images: { logoImageId: string | null; bannerImageId: string | null; itemImageIds: Record<string, string> };
};

const UNIT_PATTERN = /^[a-z][a-z0-9 .]{0,15}$/i;
const DEMO_ITEM_CAP = 100;

/** A real (not filler) value of a field, or null. */
function real<T>(f: Field<T>): T | null {
  return f.source === "placeholder" ? null : f.value;
}

function looksLikeVpa(s: string): boolean {
  return findForbiddenPaymentField(s) !== null;
}

/** Optional free text: trimmed, capped, and blanked when it carries a UPI id. */
function safeText(v: string | null | undefined, max: number): string | undefined {
  if (!v) return undefined;
  const s = v.replace(/\s+/g, " ").trim().slice(0, max).trim();
  if (!s || looksLikeVpa(s)) return undefined;
  return s;
}

function cap(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max).trim();
}

/** "Kurti" + "Large" → "Kurti (Large)", within 80 characters. */
function variantName(name: string, label: string): string {
  const tail = ` (${cap(label, 40)})`;
  return `${cap(name, ITEM_NAME_MAX - tail.length)}${tail}`;
}

/** A name not yet in `used` (case-insensitive): "Brownie", "Brownie 2", … */
function uniqueName(name: string, used: Set<string>): string {
  if (!used.has(itemKey(name))) return name;
  for (let n = 2; ; n++) {
    const suffix = ` ${n}`;
    const candidate = `${cap(name, ITEM_NAME_MAX - suffix.length)}${suffix}`;
    if (!used.has(itemKey(candidate))) return candidate;
  }
}

/** Throws StoreBuilderError("invalid_input") when the draft cannot become a store (no name, no priced item). */
export function draftToCommitPlan(draft: StoreDraftData, draftId: string): CommitPlan {
  const prof = draft.profile;
  const vocab = vocabularyFor(prof.category.value);
  const problems: string[] = [];

  const name = real(prof.name)?.replace(/\s+/g, " ").trim() ?? "";
  if (!name) problems.push("the store has no name (set_profile name)");
  else if (name.length > STORE_NAME_MAX - DEMO_NAME_SUFFIX.length) {
    problems.push(`the store name is longer than ${STORE_NAME_MAX - DEMO_NAME_SUFFIX.length} characters`);
  } else if (looksLikeVpa(name)) problems.push("the store name looks like a UPI id; give the store its real name");
  const category = real(prof.category);
  if (!category) problems.push("the kind of store is not set (set_category)");

  const skipped: CommitPlan["skipped"] = [];
  const items: DemoStoreCreateInput["items"] = [];
  const itemImageIds: Record<string, string> = {};
  const used = new Set<string>();

  for (const it of draft.items) {
    const itemName = it.name.value?.replace(/\s+/g, " ").trim() ?? "";
    if (it.placeholder) {
      skipped.push({ key: it.key, name: itemName || it.key, reason: "placeholder" });
      continue;
    }
    if (!itemName) {
      skipped.push({ key: it.key, name: it.key, reason: "no_price" });
      continue;
    }
    if (looksLikeVpa(itemName)) {
      problems.push(`${it.key} "${itemName}" looks like a UPI id; rename it (set_item)`);
      continue;
    }
    const base = {
      unit: it.unit.value && UNIT_PATTERN.test(it.unit.value.trim()) ? it.unit.value.trim() : undefined,
      category: safeText(it.category.value, ITEM_CATEGORY_MAX),
      description: safeText(it.description.value, ITEM_DESCRIPTION_MAX),
    };
    const itemPrice = validPrice(it.pricePaise.value);
    const rows: { name: string; price: number | null }[] =
      it.variants.length > 0
        ? it.variants.map((v) => ({ name: variantName(itemName, v.label), price: validPrice(v.pricePaise) ?? itemPrice }))
        : [{ name: cap(itemName, ITEM_NAME_MAX), price: itemPrice }];
    for (const row of rows) {
      if (row.price === null) {
        skipped.push({ key: it.key, name: row.name, reason: "no_price" });
        continue;
      }
      if (items.length >= Math.min(DEMO_ITEM_CAP, MAX_DRAFT_ITEMS)) {
        problems.push(`more than ${DEMO_ITEM_CAP} ${vocab.items} once sizes are split out; remove some`);
        break;
      }
      const finalName = uniqueName(row.name, used);
      used.add(itemKey(finalName));
      items.push({
        name: finalName,
        price_paise: row.price,
        ...(base.unit ? { unit: base.unit } : {}),
        ...(base.category ? { category: base.category } : {}),
        ...(base.description ? { description: base.description } : {}),
        ...(it.priceAssumed ? { sample_price: true } : {}),
      });
      if (it.imageId) itemImageIds[finalName] = it.imageId;
    }
  }

  if (items.length === 0) {
    const unpriced = skipped.filter((s) => s.reason === "no_price").map((s) => `"${s.name}"`);
    problems.push(
      unpriced.length > 0
        ? `no ${vocab.item} has a price yet: set one (set_item with pricePaise) for ${unpriced.slice(0, 10).join(", ")}`
        : `there are no real ${vocab.items} yet: add at least one with a price (add_items)`,
    );
  }
  if (problems.length > 0) {
    throw sbError.invalid(`This draft can't become a store yet: ${problems.join("; ")}.`, { problems });
  }

  const tagline = normaliseStoreTagline(real(prof.tagline));
  const instagram = normaliseInstagramHandle(real(prof.instagram));
  const phone = toIndianMobile(real(prof.whatsapp)) ?? toIndianMobile(real(prof.phone));
  const theme = real(prof.theme);

  const profile: Record<string, unknown> = {
    name,
    category,
    languages: prof.languages.length > 0 ? prof.languages : ["en"],
    fulfilment: prof.fulfilment,
    delivery_fee_paise: 0,
  };
  const area = safeText(real(prof.area), AREA_MAX);
  if (area) profile.area = area;
  if (tagline && isValidStoreTagline(tagline) && !looksLikeVpa(tagline)) profile.tagline = tagline;
  if (theme) profile.theme = theme;
  if (instagram) profile.instagram = instagram;
  if (phone) profile.display_phone = phone;

  const raw = { external_ref: draftExternalRef(draftId), profile, items, sample_orders: [] };
  // Belt and braces: everything above blanks or refuses; this must now find nothing.
  const hit = findForbiddenPaymentField(raw);
  if (hit) throw sbError.invalid(`This draft can't become a store yet: ${hit} looks like payment details; remove it.`);

  const parsed = demoStoreCreateSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    throw sbError.invalid(`This draft can't become a store yet: ${issues.slice(0, 5).join("; ")}.`, { issues });
  }
  return {
    input: parsed.data,
    skipped,
    images: { logoImageId: draft.logoImageId, bannerImageId: draft.bannerImageId, itemImageIds },
  };
}
