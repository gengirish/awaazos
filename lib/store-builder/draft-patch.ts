/**
 * Applies a validated DraftPatch to a draft. Pure: the input is never mutated, and a
 * patch applies whole or not at all (any failing op throws before anything is returned).
 *
 * Every value a patch sets gets source "user", confidence 1, so a later extraction never
 * overwrites it (mergeExtractionIntoDraft). `match` is an item key ("i3") or a name:
 * case-insensitive exact first, then fuzzy ≥ 0.85 with a clear winner.
 */
import { INSTAGRAM_HANDLE_MESSAGE, normaliseInstagramHandle } from "@/lib/instagram";
import { cleanCategory, cleanDishName, FUZZY_MATCH_MIN, nameSimilarity } from "@/lib/parse-menu";
import { MAX_DRAFT_ITEMS } from "@/lib/store-builder/constants";
import {
  AREA_MAX,
  CUTOFF_HINT_MAX,
  ITEM_CATEGORY_MAX,
  ITEM_DESCRIPTION_MAX,
  ITEM_UNIT_MAX,
  PLACEHOLDER_PREFIX,
  cleanText,
  itemHasPrice,
  toIndianMobile,
  userField,
} from "@/lib/store-builder/draft-map";
import { sbError } from "@/lib/store-builder/errors";
import type { DraftItem, DraftPatch, DraftPatchOp, NewItemInput, StoreDraftData } from "@/lib/store-builder/types";
import { DEMO_NAME_SUFFIX } from "@/lib/demo-store-schema";
import { STORE_NAME_MAX } from "@/lib/store-name";
import { isValidStoreTagline, normaliseStoreTagline, STORE_TAGLINE_MESSAGE } from "@/lib/store-tagline";

const STORE_NAME_LIMIT = STORE_NAME_MAX - DEMO_NAME_SUFFIX.length;
const KEY_PATTERN = /^i\d+$/i;
const LIST_MAX = 30;

function where(i: number, op: DraftPatchOp): string {
  return `ops[${i}] (${op.op})`;
}

function itemList(items: DraftItem[]): string {
  if (items.length === 0) return "The draft has no items yet.";
  const shown = items.slice(0, LIST_MAX).map((it) => `${it.key} "${it.name.value ?? "(no name)"}"`);
  const more = items.length > LIST_MAX ? `, and ${items.length - LIST_MAX} more` : "";
  return `Current items: ${shown.join(", ")}${more}.`;
}

function nameKey(s: string): string {
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

/** The index of the one item `match` names; throws invalid_input when none or several do. */
export function matchItemIndex(items: DraftItem[], match: string, label: string): number {
  const m = match.trim();
  const details = { items: items.map((it) => ({ key: it.key, name: it.name.value })) };
  if (KEY_PATTERN.test(m)) {
    const byKey = items.findIndex((it) => it.key.toLowerCase() === m.toLowerCase());
    if (byKey >= 0) return byKey;
  }
  const exact = items.flatMap((it, i) => (it.name.value && nameKey(it.name.value) === nameKey(m) ? [i] : []));
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) {
    throw sbError.invalid(
      `${label}: "${m}" matches more than one item (${exact.map((i) => items[i]!.key).join(", ")}). Use the item key instead. ${itemList(items)}`,
      details,
    );
  }
  const scored = items
    .map((it, i) => ({ i, s: it.name.value ? nameSimilarity(m, it.name.value) : 0 }))
    .filter((x) => x.s >= FUZZY_MATCH_MIN)
    .sort((a, b) => b.s - a.s);
  if (scored.length === 1 || (scored.length > 1 && scored[1]!.s < scored[0]!.s - 0.05)) return scored[0]!.i;
  if (scored.length > 1) {
    throw sbError.invalid(
      `${label}: "${m}" is close to more than one item (${scored.map((x) => items[x.i]!.key).join(", ")}). Use the item key instead. ${itemList(items)}`,
      details,
    );
  }
  throw sbError.invalid(`${label}: no item matches "${m}". ${itemList(items)}`, details);
}

function cleanItemName(raw: string, label: string): string {
  const name = cleanDishName(raw);
  if (!name) throw sbError.invalid(`${label}: the name "${raw}" is empty once cleaned up. Give a real name.`);
  return name;
}

function assertNameFree(items: DraftItem[], name: string, exceptIndex: number, label: string): void {
  const clash = items.findIndex((it, i) => i !== exceptIndex && it.name.value !== null && nameKey(it.name.value) === nameKey(name));
  if (clash >= 0) {
    throw sbError.invalid(`${label}: there is already an item called "${items[clash]!.name.value}" (${items[clash]!.key}). Use set_item on it, or pick another name.`);
  }
}

function optText(v: string | null | undefined, max: number): string | null {
  return cleanText(v ?? null, max);
}

function optCategory(v: string | null | undefined): string | null {
  return cleanCategory(v ?? undefined)?.slice(0, ITEM_CATEGORY_MAX).trim() || null;
}

function setProfile(draft: StoreDraftData, op: Extract<DraftPatchOp, { op: "set_profile" }>, label: string): void {
  const raw = op.value === null ? null : op.value.trim() || null;
  const p = draft.profile;
  switch (op.field) {
    case "name": {
      const name = cleanText(raw, 200);
      if (name && name.length > STORE_NAME_LIMIT) {
        throw sbError.invalid(`${label}: the store name is too long; keep it to ${STORE_NAME_LIMIT} characters.`);
      }
      p.name = userField(name);
      return;
    }
    case "tagline": {
      const t = normaliseStoreTagline(raw);
      if (!isValidStoreTagline(t)) throw sbError.invalid(`${label}: ${STORE_TAGLINE_MESSAGE}`);
      p.tagline = userField(t);
      return;
    }
    case "phone":
    case "whatsapp": {
      if (raw === null) {
        p[op.field] = userField<string>(null);
        return;
      }
      const e164 = toIndianMobile(raw);
      if (!e164) {
        throw sbError.invalid(
          `${label}: "${op.field}" must be a 10-digit Indian mobile number starting with 6, 7, 8 or 9 (optionally with +91).`,
        );
      }
      p[op.field] = userField(e164);
      return;
    }
    case "instagram": {
      const h = normaliseInstagramHandle(raw);
      if (h === null) throw sbError.invalid(`${label}: ${INSTAGRAM_HANDLE_MESSAGE}`);
      p.instagram = userField(h || null);
      return;
    }
    case "area":
      p.area = userField(cleanText(raw, AREA_MAX));
      return;
    case "cutoffHint":
      p.cutoffHint = userField(cleanText(raw, CUTOFF_HINT_MAX));
      return;
  }
}

function setItem(draft: StoreDraftData, op: Extract<DraftPatchOp, { op: "set_item" }>, label: string): void {
  const idx = matchItemIndex(draft.items, op.match, label);
  const it = draft.items[idx]!;
  const s = op.set;
  let real = false;
  if (s.name !== undefined) {
    const name = cleanItemName(s.name, label);
    assertNameFree(draft.items, name, idx, label);
    it.name = userField(name);
    real = true;
  }
  if (s.description !== undefined) it.description = userField(optText(s.description, ITEM_DESCRIPTION_MAX));
  if (s.pricePaise !== undefined) {
    it.pricePaise = userField(s.pricePaise);
    if (s.pricePaise !== null) real = true;
  }
  if (s.unit !== undefined) it.unit = userField(optText(s.unit, ITEM_UNIT_MAX));
  if (s.category !== undefined) it.category = userField(optCategory(s.category));
  if (s.variants !== undefined) {
    const seen = new Set<string>();
    it.variants = s.variants.filter((v) => {
      const k = v.label.trim().toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).map((v) => ({ label: v.label.trim(), pricePaise: v.pricePaise }));
    if (it.variants.some((v) => v.pricePaise !== null)) real = true;
  }
  // Any price written without `priceAssumed` is the seller's: it clears an earlier assumption.
  if (s.pricePaise !== undefined || s.variants !== undefined || s.priceAssumed !== undefined) {
    setPriceAssumed(it, s.priceAssumed === true);
  }
  // An example item the seller has made their own is no longer filler.
  if (it.placeholder && real) {
    it.placeholder = false;
    // Kept under the example's name: drop the "[Sample] " marker, it is the seller's item now.
    if (it.name.source === "placeholder" && it.name.value) {
      const name = cleanItemName(it.name.value.replace(PLACEHOLDER_PREFIX, ""), label);
      assertNameFree(draft.items, name, idx, label);
      it.name = userField(name);
    }
  }
}

function newItem(input: NewItemInput, key: string, label: string): DraftItem {
  const item: DraftItem = {
    key,
    name: userField(cleanItemName(input.name, label)),
    description: userField(optText(input.description, ITEM_DESCRIPTION_MAX)),
    pricePaise: userField(input.pricePaise ?? null),
    unit: userField(optText(input.unit, ITEM_UNIT_MAX)),
    category: userField(optCategory(input.category)),
    variants: (input.variants ?? []).map((v) => ({ label: v.label.trim(), pricePaise: v.pricePaise })),
    imageId: null,
    placeholder: false,
  };
  setPriceAssumed(item, input.priceAssumed === true);
  return item;
}

/** Marks an item's price as assumed only while it has one; otherwise drops the mark. */
function setPriceAssumed(it: DraftItem, assumed: boolean): void {
  if (assumed && itemHasPrice(it)) it.priceAssumed = true;
  else delete it.priceAssumed;
}

function addItems(draft: StoreDraftData, op: Extract<DraftPatchOp, { op: "add_items" }>, label: string): void {
  // Real items replace the untouched filler examples (their keys are never reused).
  draft.items = draft.items.filter((it) => !it.placeholder);
  for (const input of op.items) {
    if (draft.items.length >= MAX_DRAFT_ITEMS) {
      throw sbError.invalid(`${label}: a draft holds at most ${MAX_DRAFT_ITEMS} items. Remove some first.`);
    }
    const item = newItem(input, `i${draft.nextItemNo}`, label);
    assertNameFree(draft.items, item.name.value!, -1, label);
    draft.items.push(item);
    draft.nextItemNo++;
  }
}

/** Throws StoreBuilderError("invalid_input") naming the op that could not apply (e.g. no item matches). */
export function applyDraftPatch(draft: StoreDraftData, patch: DraftPatch): StoreDraftData {
  const out = structuredClone(draft);
  patch.ops.forEach((op, i) => {
    const label = where(i, op);
    switch (op.op) {
      case "set_profile":
        setProfile(out, op, label);
        break;
      case "set_category":
        out.profile.category = userField(op.value);
        break;
      case "set_fulfilment":
        out.profile.fulfilment = op.value;
        break;
      case "set_languages":
        out.profile.languages = [...new Set(op.value)];
        break;
      case "set_theme":
        out.profile.theme = userField(op.value);
        break;
      case "set_item":
        setItem(out, op, label);
        break;
      case "remove_item": {
        const idx = matchItemIndex(out.items, op.match, label);
        out.items.splice(idx, 1);
        break;
      }
      case "add_items":
        addItems(out, op, label);
        break;
    }
  });
  return out;
}
