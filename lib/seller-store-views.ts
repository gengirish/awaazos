/**
 * "Your store was opened 42 times in the last 7 days": the seller's own store
 * views on the orders board. Pure and client-safe; the read is
 * `readVendorStoreViews` in lib/store-views.ts, the counting is the `/s/[slug]`
 * render (full page loads by a buyer's browser, never the store's own staff,
 * never demo stores).
 *
 * Honest about what it counts: page opens, not people. One buyer opening the
 * link three times is three. Nothing about who opened it is kept, so nothing
 * about them can be shown.
 */
import type { FunnelSource } from "@/lib/order-funnel";

/** Days in the window, today included. */
export const SELLER_VIEWS_DAYS = 7;

/** Seller words for where a visit came from. "Direct" is any untagged link: copied, QR, typed. */
export const SELLER_SOURCE_LABEL: Record<FunnelSource, string> = {
  instagram: "Instagram",
  whatsapp: "WhatsApp",
  direct: "Link or QR",
  other: "Facebook and others",
};

export type SellerStoreViewsInput = {
  bySource: Record<FunnelSource, number>;
  lastDay: number;
  /** When counting began for every store; null before the first view anywhere. */
  since: Date | null;
  /** 00:00 IST of the window's first day. */
  windowStart: Date;
};

export type SellerStoreViews = {
  total: number;
  headline: string;
  /** "Instagram 30 · WhatsApp 8", biggest first, zeros left out; null when nothing was counted. */
  sources: string | null;
  /** "5 today", null when none today. */
  today: string | null;
  /** Counting began inside the window, so the number covers fewer days than it says. */
  countedSince: Date | null;
};

function times(n: number): string {
  if (n === 1) return "once";
  if (n === 2) return "twice";
  return `${n.toLocaleString("en-IN")} times`;
}

export function sellerStoreViews(input: SellerStoreViewsInput): SellerStoreViews {
  const entries = (Object.entries(input.bySource) as [FunnelSource, number][]).filter(([, n]) => n > 0);
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  entries.sort((a, b) => b[1] - a[1]);
  const countedSince = input.since && input.since.getTime() > input.windowStart.getTime() ? input.since : null;

  return {
    total,
    headline:
      total === 0
        ? `Nobody opened your store in the last ${SELLER_VIEWS_DAYS} days`
        : `Your store was opened ${times(total)} in the last ${SELLER_VIEWS_DAYS} days`,
    sources: entries.length
      ? entries.map(([source, n]) => `${SELLER_SOURCE_LABEL[source]} ${n.toLocaleString("en-IN")}`).join(" · ")
      : null,
    today: input.lastDay > 0 ? `${input.lastDay.toLocaleString("en-IN")} today` : null,
    countedSince,
  };
}
