/**
 * Request validation for the internal demo-store API (server half:
 * lib/demo-store.ts, docs: docs/INTERNAL_DEMO_STORES.md). Pure, no Prisma.
 *
 * The body is snake_case because the caller is an outreach workflow, not our
 * own client. Every object is `.strict()`, so an unexpected key is a 400, and
 * `findForbiddenPaymentField` runs first so a request carrying a UPI id, bank
 * details or payment keys is refused by name rather than as "unknown key".
 * A demo store's UPI id is always DEMO_UPI_ID.
 */
import type { FulfilmentMode, StallType } from "@prisma/client";
import { z } from "zod";

import { STORE_NAME_MAX } from "@/lib/store-name";
import { STORE_TAGLINE_MAX } from "@/lib/store-tagline";
import { STORE_THEMES } from "@/lib/store-theme";

export const DEMO_UPI_ID = "demo@upi";
export const DEMO_NAME_SUFFIX = " (DEMO)";
export const DEMO_CLAIM_TTL_DAYS = 7;
export const DEMO_CREATES_PER_DAY = 20;

/** Only reserved-looking numbers: 91 99999 xxxxx, with or without "+". */
export const SAMPLE_PHONE_PATTERN = /^\+?9199999\d{5}$/;

/** Same ceiling as the voice menu builder (lib/parse-menu.ts): ₹1,00,000. */
export const DEMO_MAX_PRICE_PAISE = 10_000_000;
const MAX_ITEMS = 100;
const MAX_ORDERS = 50;
const MAX_LINE_QTY = 99;
/** `MenuItem.description` is VarChar(200). */
export const ITEM_DESCRIPTION_MAX = 200;

/**
 * Outreach category → StallType, shown as the store-type chip on /s/<slug>.
 * The type also decides the store's kind (lib/store-vocabulary.ts): the
 * product categories get "Products" wording, the photo gallery and product
 * emoji. `general` is a kitchen (the sign-up default), so a seller of
 * anything else must not be filed under it.
 */
export const DEMO_CATEGORIES = {
  home_bakery: "HOME_BAKERY",
  home_kitchen: "HOME_KITCHEN",
  cloud_kitchen: "CLOUD_KITCHEN",
  cafe: "CAFE",
  sweets: "SWEETS",
  catering: "CATERING",
  street_food: "STREET_FOOD",
  general: "GENERAL",
  jewellery_accessories: "OTHER",
  clothing: "CLOTHING",
  wellness: "OTHER",
  crafts_decor: "OTHER",
  kirana: "KIRANA",
} as const satisfies Record<string, StallType>;

export type DemoCategory = keyof typeof DEMO_CATEGORIES;

/** What the store-type chip says for a category stored as OTHER (`Vendor.stallTypeOther`, ≤ 40 chars). */
export const DEMO_CATEGORY_OTHER = {
  jewellery_accessories: "Jewellery & accessories",
  wellness: "Wellness products",
  crafts_decor: "Crafts & decor",
} as const satisfies Partial<Record<DemoCategory, string>>;

/** The Vendor columns a category sets. */
export function demoStallType(category: DemoCategory): { stallType: StallType; stallTypeOther: string | null } {
  const other = (DEMO_CATEGORY_OTHER as Partial<Record<DemoCategory, string>>)[category];
  return { stallType: DEMO_CATEGORIES[category], stallTypeOther: other ?? null };
}

/** How buyers get "Order from menu" orders → VendorSettings.menuFulfilmentMode. */
export const DEMO_FULFILMENT = { pickup: "PICKUP", delivery: "DELIVERY", both: "BOTH" } as const satisfies Record<
  string,
  FulfilmentMode
>;

type DemoFulfilment = keyof typeof DEMO_FULFILMENT;

/** Voice languages the store may use; only en/hi are offered in the app today. */
const LANGS = ["en", "hi", "te", "kn", "ta"] as const;
export const DEMO_LANGUAGES = LANGS;
export type DemoLanguage = (typeof LANGS)[number];
export const ACTIVE_VOICE_LANG: Partial<Record<(typeof LANGS)[number], string>> = { en: "en-IN", hi: "hi-IN" };

// ─── Payment-credential guard ──────────────────────────────────────

/** Key names that would carry payment details. Matched on the whole key, any depth. */
const FORBIDDEN_KEY = /(upi|vpa|bank|ifsc|account|razorpay|card|iban|swift|password|secret|token|api_?key)/i;
/** A UPI id ("name@okaxis"). "@handle" (nothing before the @) is an Instagram handle, not a VPA. */
const VPA_VALUE = /[a-z0-9._-]{2,}@[a-z][a-z0-9]{1,}/i;

/**
 * The path of the first key or value that looks like payment credentials, or
 * null. Runs on the raw JSON before schema parsing.
 */
export function findForbiddenPaymentField(value: unknown, path: string[] = []): string | null {
  if (typeof value === "string") {
    return VPA_VALUE.test(value) ? path.join(".") || "(body)" : null;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findForbiddenPaymentField(value[i], [...path, String(i)]);
      if (hit) return hit;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEY.test(k)) return [...path, k].join(".");
      const hit = findForbiddenPaymentField(v, [...path, k]);
      if (hit) return hit;
    }
  }
  return null;
}

// ─── Schemas ────────────────────────────────────────────────────────

const paise = (max: number) => z.number().int("must be whole paise").min(0).max(max);

export const externalRefSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{2,79}$/, "lowercase letters, digits and dashes, 3–80 characters");

const itemSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    unit: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9 .]{0,15}$/i, "a short unit such as kg, piece, box")
      .optional(),
    price_paise: paise(DEMO_MAX_PRICE_PAISE).refine((n) => n > 0, "must be more than 0"),
    category: z.string().trim().min(1).max(40).optional(),
    /** One line for buyers under the name (`MenuItem.description`). */
    description: z.string().trim().min(1).max(ITEM_DESCRIPTION_MAX).optional(),
    /** A placeholder price, not the seller's: the store shows "Sample price" (`MenuItem.priceIsSample`). */
    sample_price: z.boolean().optional(),
  })
  .strict();

const orderSchema = z
  .object({
    customer_name: z.string().trim().min(1).max(60),
    customer_phone: z.string().trim().regex(SAMPLE_PHONE_PATTERN, "sample phones must be 9199999xxxxx"),
    lines: z
      .array(z.object({ item: z.string().trim().min(1).max(80), qty: z.number().int().min(1).max(MAX_LINE_QTY) }).strict())
      .min(1)
      .max(20),
    event_date: z.string().datetime({ offset: true }).optional(),
    advance_paid_paise: paise(DEMO_MAX_PRICE_PAISE * MAX_LINE_QTY).default(0),
    status: z.enum(["placed", "confirmed", "delivered", "cancelled"]).default("placed"),
  })
  .strict();

export const demoStoreCreateSchema = z
  .object({
    external_ref: externalRefSchema,
    /** The prospect's first name, kept for the outreach message. Never shown on the store. */
    contact_name: z.string().trim().min(1).max(40).optional(),
    profile: z
      .object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(STORE_NAME_MAX - DEMO_NAME_SUFFIX.length),
        category: z.enum(Object.keys(DEMO_CATEGORIES) as [DemoCategory, ...DemoCategory[]]).default("general"),
        area: z.string().trim().min(1).max(120).optional(),
        /** `VendorSettings.tagline`, lib/store-tagline.ts rules: one line, 2–120 characters. */
        tagline: z
          .string()
          .transform((s) => s.replace(/\s+/g, " ").trim())
          .pipe(z.string().min(2).max(STORE_TAGLINE_MAX))
          .optional(),
        /** `VendorSettings.theme` (lib/store-theme.ts); omitted → the column default, orange. */
        theme: z.enum(STORE_THEMES).optional(),
        instagram: z.string().trim().min(1).max(120).optional(),
        display_phone: z
          .string()
          .trim()
          .regex(/^\+?(91)?[6-9]\d{9}$/, "an Indian mobile number")
          .optional(),
        languages: z.array(z.enum(LANGS)).min(1).max(5).default(["en"]),
        fulfilment: z
          .enum(Object.keys(DEMO_FULFILMENT) as [DemoFulfilment, ...DemoFulfilment[]])
          .default("pickup"),
        delivery_fee_paise: paise(100_000).default(0),
      })
      .strict(),
    items: z.array(itemSchema).min(1).max(MAX_ITEMS),
    sample_orders: z.array(orderSchema).max(MAX_ORDERS).default([]),
  })
  .strict()
  .superRefine((body, ctx) => {
    const prices = new Map<string, number>();
    body.items.forEach((item, i) => {
      const key = itemKey(item.name);
      if (prices.has(key)) {
        ctx.addIssue({ code: "custom", path: ["items", i, "name"], message: "duplicate item name" });
      }
      prices.set(key, item.price_paise);
    });
    body.sample_orders.forEach((order, o) => {
      let total = 0;
      order.lines.forEach((line, l) => {
        const price = prices.get(itemKey(line.item));
        if (price === undefined) {
          ctx.addIssue({
            code: "custom",
            path: ["sample_orders", o, "lines", l, "item"],
            message: "not one of the items in this request",
          });
          return;
        }
        total += price * line.qty;
      });
      if (order.advance_paid_paise > total) {
        ctx.addIssue({
          code: "custom",
          path: ["sample_orders", o, "advance_paid_paise"],
          message: "more than the order total",
        });
      }
    });
  });

export type DemoStoreCreateInput = z.infer<typeof demoStoreCreateSchema>;
export type DemoSampleOrderInput = DemoStoreCreateInput["sample_orders"][number];

export const demoHandoverSchema = z.object({ owner_email: z.string().trim().toLowerCase().email().max(254) }).strict();

/** "Set up their login" (POST …/handover/login): the admin picks the seller's email and password. */
export const demoLoginHandoverSchema = z
  .object({
    owner_name: z.string().trim().min(1).max(80),
    owner_email: z.string().trim().toLowerCase().email().max(254),
    // The policy (lib/password-strength.ts) is checked in handOverWithLogin, with its reason.
    password: z.string().min(1).max(128),
    sample_orders: z.enum(["archive", "delete"]).default("archive"),
  })
  .strict();

/** Items are matched by name, trimmed and case-insensitive. */
export function itemKey(name: string): string {
  return name.trim().toLowerCase();
}

/** The voice language a demo store gets: the first requested one the app offers, else English. */
export function demoVoiceLang(languages: readonly string[]): string {
  for (const l of languages) {
    const v = ACTIVE_VOICE_LANG[l as keyof typeof ACTIVE_VOICE_LANG];
    if (v) return v;
  }
  return "en-IN";
}

/** What the store header and app shell show: "Prankie's Bakery (DEMO)". The stored name stays clean. */
export function displayStoreName(store: { name: string; isDemo: boolean }): string {
  return store.isDemo ? `${store.name}${DEMO_NAME_SUFFIX}` : store.name;
}
