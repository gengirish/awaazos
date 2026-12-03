import { describe, expect, it } from "vitest";

import { PLAN_PRICES_PAISE } from "@/lib/constants";
import { absoluteUrl, isoDuration, istDayIso, jsonLdScript, schemaPrice } from "@/lib/json-ld";
import { MARKETING_FAQ } from "@/lib/marketing-faq";
import { painReelById, painReelIds } from "@/lib/pain-reels";
import { MARKETED_PLANS, PLAN_MARKETING } from "@/lib/plan-copy";
import { faqPageJsonLd, painReelVideoJsonLd, pricingJsonLd, productJsonLd } from "@/lib/structured-data";
import { subscriptionBasePaise } from "@/lib/subscription";

const ORIGIN = "https://awaazdo.store";

describe("json-ld helpers", () => {
  it("escapes < so a value can't close the script tag", () => {
    const out = jsonLdScript({ name: "</script><script>alert(1)</script>" });
    expect(out).not.toContain("<");
    expect(JSON.parse(out).name).toBe("</script><script>alert(1)</script>");
  });

  it("makes paths absolute and leaves absolute URLs alone", () => {
    expect(absoluteUrl(ORIGIN, "/pain-reels/a.mp4")).toBe("https://awaazdo.store/pain-reels/a.mp4");
    expect(absoluteUrl(`${ORIGIN}/`, "food/samosa.webp")).toBe("https://awaazdo.store/food/samosa.webp");
    expect(absoluteUrl(ORIGIN, "https://x.public.blob.vercel-storage.com/a.jpg")).toBe(
      "https://x.public.blob.vercel-storage.com/a.jpg",
    );
  });

  it("writes ISO 8601 durations", () => {
    expect(isoDuration(30)).toBe("PT30S");
    expect(isoDuration(60)).toBe("PT1M");
    expect(isoDuration(95)).toBe("PT1M35S");
  });

  it("dates an IST day with its offset, and prices in rupees", () => {
    expect(istDayIso("2026-11-19")).toBe("2026-11-19T00:00:00+05:30");
    expect(schemaPrice(64900)).toBe(649);
    expect(schemaPrice(31950)).toBe(319.5);
  });
});

describe("painReelVideoJsonLd", () => {
  const base = "https://blob.example/pain-reels";

  it.each(painReelIds())("%s: a complete VideoObject from the reel the page renders", (id) => {
    const reel = painReelById(id, base)!;
    const ld = painReelVideoJsonLd(reel, ORIGIN);
    expect(ld["@type"]).toBe("VideoObject");
    expect(ld.name).toBe(reel.hook);
    expect(ld.description.length).toBeGreaterThan(0);
    expect(ld.contentUrl).toBe(`${base}/${id}.mp4`);
    expect(ld.thumbnailUrl).toEqual([`${base}/${id}.jpg`]);
    expect(ld.uploadDate).toMatch(/^2026-\d{2}-\d{2}T00:00:00\+05:30$/);
    expect(ld.duration).toMatch(/^PT(\d+M)?(\d+S)?$/);
    expect(ld).not.toHaveProperty("embedUrl");
  });

  it("uses the transcript lines as the description and makes a relative base absolute", () => {
    const reel = painReelById("orders_scattered", "/pain-reels")!;
    const ld = painReelVideoJsonLd(reel, ORIGIN);
    expect(ld.description).toBe(reel.lines.join(" "));
    expect(ld.contentUrl).toBe("https://awaazdo.store/pain-reels/orders_scattered.mp4");
    expect(ld.duration).toBe("PT55S");
    expect(ld.uploadDate).toBe("2026-11-19T00:00:00+05:30");
  });
});

describe("productJsonLd", () => {
  const input = {
    url: `${ORIGIN}/s/sam-store/p/item1`,
    name: "Cotton Kurti",
    description: null,
    images: [],
    storeName: "Sam Store",
    price: { kind: "one" as const, paise: 65000 },
    availability: "InStock" as const,
  };

  it("offers the shown price in INR, sold by the store", () => {
    const ld = productJsonLd(input);
    expect(ld).toEqual({
      "@context": "https://schema.org",
      "@type": "Product",
      name: "Cotton Kurti",
      url: input.url,
      offers: {
        "@type": "Offer",
        price: 650,
        priceCurrency: "INR",
        availability: "https://schema.org/InStock",
        url: input.url,
        seller: { "@type": "Organization", name: "Sam Store" },
      },
    });
  });

  it("states a description and photos only when the page shows them", () => {
    const ld = productJsonLd({ ...input, description: "Soft cotton", images: ["https://b.example/a.jpg"] });
    expect(ld.description).toBe("Soft cotton");
    expect(ld.image).toEqual(["https://b.example/a.jpg"]);
  });

  it("gives a range over sizes as an AggregateOffer", () => {
    const ld = productJsonLd({
      ...input,
      price: { kind: "range", lowPaise: 59900, highPaise: 79900, offerCount: 3 },
      availability: "PreOrder",
    });
    expect(ld.offers).toMatchObject({
      "@type": "AggregateOffer",
      lowPrice: 599,
      highPrice: 799,
      offerCount: 3,
      availability: "https://schema.org/PreOrder",
    });
  });
});

describe("pricingJsonLd", () => {
  const ld = pricingJsonLd(ORIGIN);

  it("is the app, with one offer per plan card in card order", () => {
    expect(ld).toMatchObject({
      "@type": "SoftwareApplication",
      name: "AwaazDo",
      applicationCategory: "BusinessApplication",
      operatingSystem: "Web",
      url: `${ORIGIN}/pricing`,
    });
    expect(ld.offers.map((o) => o.name)).toEqual(MARKETED_PLANS.map((p) => PLAN_MARKETING[p].label));
  });

  it.each(MARKETED_PLANS)("%s: monthly and yearly list prices, before GST", (plan) => {
    const offer = ld.offers[MARKETED_PLANS.indexOf(plan)]!;
    expect(offer.price).toBe(PLAN_PRICES_PAISE[plan] / 100);
    expect(offer.priceCurrency).toBe("INR");
    expect(PLAN_MARKETING[plan].price).toContain(`₹${offer.price.toLocaleString("en-IN")}`);
    const paid = offer.priceSpecification.filter((s) => s.price > 0);
    expect(paid.map((s) => [s.billingDuration, s.price])).toEqual([
      ["P1M", subscriptionBasePaise(plan, "monthly") / 100],
      ["P1Y", subscriptionBasePaise(plan, "yearly") / 100],
    ]);
    expect(paid.every((s) => s.valueAddedTaxIncluded === false)).toBe(true);
  });

  it("puts the free trial on Starter only, as the page says", () => {
    const trials = ld.offers.map((o) => o.priceSpecification.filter((s) => s.price === 0));
    expect(trials.map((t) => t.length)).toEqual(MARKETED_PLANS.map((p) => (p === "STARTER" ? 1 : 0)));
    const starter = ld.offers[MARKETED_PLANS.indexOf("STARTER")]!;
    expect(starter.priceSpecification[0]).toMatchObject({ price: 0, billingDuration: "P30D" });
    expect(starter.description).toContain("30 days free, no card needed");
  });
});

describe("faqPageJsonLd", () => {
  it("is the visible FAQ, word for word", () => {
    const ld = faqPageJsonLd(MARKETING_FAQ);
    expect(ld.mainEntity).toHaveLength(MARKETING_FAQ.length);
    ld.mainEntity.forEach((q, i) => {
      expect(q.name).toBe(MARKETING_FAQ[i]!.question);
      expect(q.acceptedAnswer.text).toBe(MARKETING_FAQ[i]!.answer);
    });
  });
});
