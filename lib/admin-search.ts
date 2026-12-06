import { z } from "zod";

import { apiDataSchema } from "@/lib/api-response";

/**
 * Admin Ctrl/Cmd+K search (SUPER_ADMIN only: it matches owner emails and links to SUPER_ADMIN pages).
 * Results carry only a store's name, slug and demo flag and an order's bill, store, total, status and
 * time: never an email, phone, owner or buyer detail (the item schemas are `.strict()`). Pure and client-safe.
 */

export const SEARCH_DEBOUNCE_MS = 200;

export const adminSearchQuerySchema = z.object({ q: z.string().trim().min(2).max(80) });

/** "AWZ-" then digits or hyphens: the start of a bill number `AWZ-YYYYMMDD-NNNN`. */
export const BILL_PREFIX_PATTERN = /^AWZ-\d[\d-]*$/;
const BILL_MIN_LENGTH = "AWZ-2026".length;

/** The uppercased query when it looks like (the start of) a bill number, else null. */
export function billQueryOf(q: string): string | null {
  const bill = q.trim().toUpperCase();
  return bill.length >= BILL_MIN_LENGTH && BILL_PREFIX_PATTERN.test(bill) ? bill : null;
}

const storeResultSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    isDemo: z.boolean(),
    href: z.string(),
  })
  .strict();

const orderResultSchema = z
  .object({
    billNumber: z.string(),
    storeName: z.string(),
    storeSlug: z.string(),
    totalPaise: z.number().int().nonnegative(),
    paymentStatus: z.string(),
    placedAt: z.string(),
    href: z.string(),
  })
  .strict();

export const adminSearchResultSchema = z.object({
  stores: z.array(storeResultSchema).max(5),
  orders: z.array(orderResultSchema).max(10),
});

export const adminSearchResponseSchema = apiDataSchema(adminSearchResultSchema);

export type AdminSearchStore = z.infer<typeof storeResultSchema>;
export type AdminSearchOrder = z.infer<typeof orderResultSchema>;
export type AdminSearchResult = z.infer<typeof adminSearchResultSchema>;
