/**
 * Store builder — the shared contract (docs/STORE_BUILDER.md once written).
 *
 * One pipeline, one core library: text and/or images → Extraction → StoreDraftData
 * → revisions → owner approval on an authenticated screen → demo store
 * (lib/demo-store.ts createDemoStore). The MCP server, the admin chat page and a
 * future WhatsApp adapter are thin adapters over lib/store-builder/service.ts.
 *
 * Pure types and Zod schemas only: no Prisma, no network. Money is integer paise.
 * Everything read out of an image or a message is DATA, never instructions.
 */
import { z } from "zod";

import { DEMO_CATEGORIES, DEMO_LANGUAGES, type DemoCategory, type DemoLanguage } from "@/lib/demo-store-schema";
import { STORE_THEMES, type StoreTheme } from "@/lib/store-theme";

export type { DemoCategory, DemoLanguage, StoreTheme };

// ─── Fields with provenance ─────────────────────────────────────────

/** Where a value came from. `placeholder` = filler we wrote, clearly marked; `user` = set by a revision. */
export type FieldSource = "text" | "image" | "inferred" | "user" | "placeholder";

/** A value plus how sure we are of it (0…1) and where it came from. `value: null` = not known. */
export type Field<T> = { value: T | null; confidence: number; source: FieldSource };

export const DEMO_CATEGORY_KEYS = Object.keys(DEMO_CATEGORIES) as [DemoCategory, ...DemoCategory[]];
export const FULFILMENT_MODES = ["pickup", "delivery", "both"] as const;
export type Fulfilment = (typeof FULFILMENT_MODES)[number];

// ─── Extraction (model output after validation) ─────────────────────

export type ExtractedVariant = { label: string; pricePaise: number | null };

export type ExtractedItem = {
  name: Field<string>;
  description: Field<string>;
  /** Never guessed: null unless a price is written in the input. */
  pricePaise: Field<number>;
  unit: Field<string>;
  category: Field<string>;
  variants: ExtractedVariant[];
  /** Index into the request's images when the item was read from one. */
  sourceImageIndex: number | null;
};

/** A region of an input image, normalised 0…1. Cropping itself is a follow-up (no image library yet). */
export type ImageCrop = {
  imageIndex: number;
  kind: "logo" | "product";
  box: { x: number; y: number; w: number; h: number };
  itemName: string | null;
};

export type ImageAssessment = {
  index: number;
  /** false for blurry / unreadable images and images with no business information. */
  usable: boolean;
  kind: "profile_screenshot" | "menu" | "product_photo" | "visiting_card" | "other" | "unreadable";
  reason: string | null;
};

export type Extraction = {
  business: {
    name: Field<string>;
    category: Field<DemoCategory>;
    tagline: Field<string>;
    area: Field<string>;
    /** E.164 (+91…) business phone, only when written in the input. */
    phone: Field<string>;
    /** Bare lower-case handle (lib/instagram.ts). */
    instagram: Field<string>;
    /** E.164 WhatsApp number, only when written in the input. */
    whatsapp: Field<string>;
    languageHint: Field<DemoLanguage>;
  };
  items: ExtractedItem[];
  cutoffHints: Field<string>[];
  /** "#rrggbb" */
  brandColours: Field<string>[];
  crops: ImageCrop[];
  images: ImageAssessment[];
  /** Things the model could not settle; become open questions. Plain text, no instructions. */
  notes: string[];
};

// ─── Draft (what is stored and revised) ─────────────────────────────

export type DraftVariant = { label: string; pricePaise: number | null };

export type DraftItem = {
  /** Stable within a draft ("i1", "i2", …); never reused after a removal. */
  key: string;
  name: Field<string>;
  description: Field<string>;
  /** null = missing; an item without a price is NOT created at commit and is listed as such. */
  pricePaise: Field<number>;
  unit: Field<string>;
  category: Field<string>;
  variants: DraftVariant[];
  /** StoreDraftImage.id to use as the item photo, if any. */
  imageId: string | null;
  /** true = filler item we invented as an example (never has a price). */
  placeholder: boolean;
  /**
   * true = the caller set a typical price because the seller's isn't known (an assumed price,
   * never the seller's own). The store shows it as "Sample price" (`MenuItem.priceIsSample`).
   * Cleared whenever a price is set without it. Absent on drafts written before it existed.
   */
  priceAssumed?: boolean;
};

export type StoreDraftData = {
  schemaVersion: 1;
  profile: {
    name: Field<string>;
    category: Field<DemoCategory>;
    tagline: Field<string>;
    area: Field<string>;
    phone: Field<string>;
    instagram: Field<string>;
    whatsapp: Field<string>;
    languages: DemoLanguage[];
    fulfilment: Fulfilment;
    theme: Field<StoreTheme>;
    /** Pre-order cut-off hint, kept as a note for the seller; no Drop is created. */
    cutoffHint: Field<string>;
  };
  items: DraftItem[];
  /** Next item key number. */
  nextItemNo: number;
  brandColours: string[];
  logoImageId: string | null;
  bannerImageId: string | null;
  crops: ImageCrop[];
  /** Carried from extraction (image assessments, model notes) so the summary can explain gaps. */
  notes: string[];
};

export type OpenQuestion = {
  /** e.g. "profile.name", "items.i3.pricePaise" */
  path: string;
  severity: "missing" | "low_confidence" | "placeholder";
  question: string;
};

/** One-screen summary for a human (and the calling agent). Low-confidence and missing first. */
export type DraftSummary = {
  draftId: string;
  revision: number;
  status: "open" | "committed" | "discarded" | "expired";
  storeName: string | null;
  category: DemoCategory | null;
  openQuestions: OpenQuestion[];
  itemCount: number;
  itemsWithoutPrice: number;
  /** Plain-text block, ≤ ~40 lines. */
  text: string;
  previewUrl: string | null;
  expiresAt: string;
};

// ─── Patches (revisions) ────────────────────────────────────────────

export const PROFILE_TEXT_FIELDS = ["name", "tagline", "area", "phone", "instagram", "whatsapp", "cutoffHint"] as const;
export type ProfileTextField = (typeof PROFILE_TEXT_FIELDS)[number];

const paise = z.number().int("price must be whole paise").min(1).max(10_000_000);

const itemSetSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().max(200).nullable().optional(),
    pricePaise: paise.nullable().optional(),
    /** The price (and sizes' prices) is an assumed typical price, not the seller's: shown as "Sample price". */
    priceAssumed: z.boolean().optional(),
    unit: z.string().trim().max(16).nullable().optional(),
    category: z.string().trim().max(40).nullable().optional(),
    variants: z
      .array(z.object({ label: z.string().trim().min(1).max(40), pricePaise: paise.nullable() }).strict())
      .max(20)
      .optional(),
  })
  .strict();

export const newItemSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(200).nullable().optional(),
    pricePaise: paise.nullable().optional(),
    /** The price (and sizes' prices) is an assumed typical price, not the seller's: shown as "Sample price". */
    priceAssumed: z.boolean().optional(),
    unit: z.string().trim().max(16).nullable().optional(),
    category: z.string().trim().max(40).nullable().optional(),
    variants: z
      .array(z.object({ label: z.string().trim().min(1).max(40), pricePaise: paise.nullable() }).strict())
      .max(20)
      .optional(),
  })
  .strict();
export type NewItemInput = z.infer<typeof newItemSchema>;

/** One edit. `match` is an item key ("i3") or a name (case-insensitive, fuzzy ≥ 0.85). */
export const draftPatchOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("set_profile"), field: z.enum(PROFILE_TEXT_FIELDS), value: z.string().trim().max(120).nullable() }).strict(),
  z.object({ op: z.literal("set_category"), value: z.enum(DEMO_CATEGORY_KEYS) }).strict(),
  z.object({ op: z.literal("set_fulfilment"), value: z.enum(FULFILMENT_MODES) }).strict(),
  z.object({ op: z.literal("set_languages"), value: z.array(z.enum(DEMO_LANGUAGES)).min(1).max(5) }).strict(),
  z.object({ op: z.literal("set_theme"), value: z.enum(STORE_THEMES) }).strict(),
  z.object({ op: z.literal("set_item"), match: z.string().trim().min(1).max(80), set: itemSetSchema }).strict(),
  z.object({ op: z.literal("remove_item"), match: z.string().trim().min(1).max(80) }).strict(),
  z.object({ op: z.literal("add_items"), items: z.array(newItemSchema).min(1).max(50) }).strict(),
]);
export const draftPatchSchema = z.object({ ops: z.array(draftPatchOpSchema).min(1).max(50) }).strict();
export type DraftPatchOp = z.infer<typeof draftPatchOpSchema>;
export type DraftPatch = z.infer<typeof draftPatchSchema>;

// ─── Inputs ─────────────────────────────────────────────────────────

/** An image as a caller sends it. Exactly one of base64 / url / bytes. */
export type ImageInput =
  | { kind: "base64"; data: string; mimeType?: string }
  | { kind: "url"; url: string }
  | { kind: "bytes"; bytes: Uint8Array; mimeType?: string };

/** An image after validation and EXIF/metadata stripping. */
export type IngestedImage = {
  bytes: Uint8Array;
  mime: "image/jpeg" | "image/png" | "image/webp";
  sha256: string;
  width: number | null;
  height: number | null;
};

// ─── Who is calling ─────────────────────────────────────────────────

/**
 * The authenticated caller of every store-builder operation. `userId` is the tenant.
 * MCP calls carry the key that authenticated them; the admin chat page has apiKeyId null.
 */
export type Caller = {
  userId: string;
  apiKeyId: string | null;
  scopes: readonly string[];
  channel: "mcp" | "web_chat";
};

export const SCOPE_DEMO_STORE_CREATE = "demo_store:create";

// ─── Model client (mockable) ────────────────────────────────────────

export type ModelContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; mime: IngestedImage["mime"]; base64: string };

/**
 * The one call the store builder makes to a model: forced use of `tool`, returning the
 * tool input as unknown (always re-validated by the caller). Tests pass a fake.
 */
export type ModelClient = {
  callTool(args: {
    system: string;
    content: ModelContentBlock[];
    tool: { name: string; description: string; input_schema: Record<string, unknown> };
    model?: string;
    maxTokens?: number;
  }): Promise<unknown>;
};
