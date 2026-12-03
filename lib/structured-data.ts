/**
 * The schema.org objects our public pages carry (rules in lib/json-ld.ts: page data only, absolute
 * URLs, rendered through `<JsonLd>`). Pure; callers pass the data the page itself renders.
 *
 * - `/v/<id>`: a VideoObject per Reel (`painReelVideoJsonLd`). No `embedUrl`: we have no separate
 *   embeddable player, and a watch page is not one.
 * - `/s/<slug>/p/<itemId>`: a Product whose offer is the price and availability the opened row shows
 *   (`productJsonLd`, inputs built in app/s/[slug]/storefront-view.tsx).
 * - `/pricing`: the app as a SoftwareApplication with one Offer per plan card (`pricingJsonLd`).
 * - `/` and `/pricing`: FAQPage of the visible "Questions sellers ask" (`faqPageJsonLd`). Plain
 *   machine-readable markup only: Google shows FAQ rich results for few sites, and none is expected.
 */
import { BRAND_NAME } from "@/lib/brand";
import { TRIAL_DAYS } from "@/lib/constants";
import { absoluteUrl, isoDuration, istDayIso, schemaPrice } from "@/lib/json-ld";
import type { FaqItem } from "@/lib/marketing-faq";
import type { ResolvedPainReel } from "@/lib/pain-reels";
import { MARKETED_PLANS, PLAN_MARKETING, type MarketedPlan } from "@/lib/plan-copy";
import { subscriptionBasePaise } from "@/lib/subscription";

const CONTEXT = "https://schema.org";

/** A Reel's page: name is its heading, description the "What the video says" lines (else the line under the heading). */
export function painReelVideoJsonLd(reel: ResolvedPainReel, origin: string) {
  return {
    "@context": CONTEXT,
    "@type": "VideoObject",
    name: reel.hook,
    description: reel.lines.length > 0 ? reel.lines.join(" ") : reel.sub,
    thumbnailUrl: [absoluteUrl(origin, reel.poster)],
    uploadDate: istDayIso(reel.publishedAt),
    duration: isoDuration(reel.seconds),
    contentUrl: absoluteUrl(origin, reel.src),
  };
}

export type ProductAvailability = "InStock" | "OutOfStock" | "SoldOut" | "PreOrder";

/** What the opened row shows: one price, or "from ₹X" over its sizes. Paise. */
export type ProductPrice =
  | { kind: "one"; paise: number }
  | { kind: "range"; lowPaise: number; highPaise: number; offerCount: number };

export type ProductLdInput = {
  /** The page's own absolute URL (its canonical). */
  url: string;
  name: string;
  /** Only when the page shows one. */
  description: string | null;
  /** Absolute photo URLs, cover first. */
  images: readonly string[];
  /** The store name as the page header shows it. */
  storeName: string;
  price: ProductPrice;
  availability: ProductAvailability;
};

export function productJsonLd(input: ProductLdInput) {
  const common = {
    priceCurrency: "INR",
    availability: `${CONTEXT}/${input.availability}`,
    url: input.url,
    seller: { "@type": "Organization", name: input.storeName },
  };
  const offers =
    input.price.kind === "one"
      ? { "@type": "Offer", price: schemaPrice(input.price.paise), ...common }
      : {
          "@type": "AggregateOffer",
          lowPrice: schemaPrice(input.price.lowPaise),
          highPrice: schemaPrice(input.price.highPaise),
          offerCount: input.price.offerCount,
          ...common,
        };
  return {
    "@context": CONTEXT,
    "@type": "Product",
    name: input.name,
    ...(input.description ? { description: input.description } : {}),
    ...(input.images.length > 0 ? { image: [...input.images] } : {}),
    url: input.url,
    offers,
  };
}

function planOffer(plan: MarketedPlan, url: string) {
  const copy = PLAN_MARKETING[plan];
  const monthly = subscriptionBasePaise(plan, "monthly");
  const yearly = subscriptionBasePaise(plan, "yearly");
  // The pricing page: "Prices exclude 18% GST", and the trial is on Starter ("Try everything for 30 days on Starter").
  const trial = plan === "STARTER";
  return {
    "@type": "Offer",
    name: copy.label,
    description: trial ? `${copy.summary} ${copy.trial}, no card needed, then ${copy.price}.` : copy.summary,
    price: schemaPrice(monthly),
    priceCurrency: "INR",
    url,
    priceSpecification: [
      ...(trial
        ? [
            {
              "@type": "UnitPriceSpecification",
              name: copy.trial,
              price: 0,
              priceCurrency: "INR",
              billingDuration: `P${TRIAL_DAYS}D`,
            },
          ]
        : []),
      {
        "@type": "UnitPriceSpecification",
        price: schemaPrice(monthly),
        priceCurrency: "INR",
        billingDuration: "P1M",
        unitCode: "MON",
        valueAddedTaxIncluded: false,
      },
      {
        "@type": "UnitPriceSpecification",
        price: schemaPrice(yearly),
        priceCurrency: "INR",
        billingDuration: "P1Y",
        unitCode: "ANN",
        valueAddedTaxIncluded: false,
      },
    ],
  };
}

/** /pricing: one Offer per plan card, in card order. */
export function pricingJsonLd(origin: string) {
  const url = absoluteUrl(origin, "/pricing");
  return {
    "@context": CONTEXT,
    "@type": "SoftwareApplication",
    name: BRAND_NAME,
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    url,
    offers: MARKETED_PLANS.map((plan) => planOffer(plan, url)),
  };
}

/** The FAQ list exactly as `components/marketing/Faq.tsx` renders it. */
export function faqPageJsonLd(items: readonly FaqItem[]) {
  return {
    "@context": CONTEXT,
    "@type": "FAQPage",
    mainEntity: items.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer },
    })),
  };
}
