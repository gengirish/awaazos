import { describe, expect, it, vi } from "vitest";

import { PLAN_LIMITS, PLAN_PRICES_PAISE, PLAN_PRICES_YEARLY_PAISE, TRIAL_DAYS } from "@/lib/constants";
import { formatINRCompact } from "@/lib/currency";
import { MAX_ITEM_PHOTOS } from "@/lib/item-photos";
import {
  EVERY_PLAN_INCLUDES,
  MARKETED_PLANS,
  PLAN_COMPARISON,
  PLAN_MARKETING,
  PLANS_FROM,
  TRIAL_END_NOTE,
  TRIAL_THEN_NOTE,
  YEARLY_DISCOUNT,
  YEARLY_MONTHS_FREE,
  type MarketedPlan,
} from "@/lib/plan-copy";

function allCopy(plan: MarketedPlan): string {
  const c = PLAN_MARKETING[plan];
  return [
    c.label,
    c.price,
    c.yearlyPrice,
    c.yearlyNote,
    c.trial,
    c.cta,
    c.ctaNote,
    c.teaser,
    c.summary,
    c.includes ?? "",
    ...c.bullets,
  ].join("\n");
}

const everyPlanCopy = EVERY_PLAN_INCLUDES.flatMap((g) => [g.title, ...g.items]).join("\n");

/** The plan a card builds on ("Everything in Lite, plus:"), or null for the base plan. */
function basePlanOf(plan: MarketedPlan): MarketedPlan | null {
  const i = MARKETED_PLANS.indexOf(plan);
  return i === 0 ? null : MARKETED_PLANS[i - 1]!;
}

/** Every bullet a plan's card shows, its own and those it inherits. */
function allBullets(plan: MarketedPlan): string[] {
  const base = basePlanOf(plan);
  return [...PLAN_MARKETING[plan].bullets, ...(base ? allBullets(base) : [])];
}

describe("plan marketing copy", () => {
  it("markets Lite, Starter and Pro, cheapest first (FREE is grandfathered)", () => {
    expect([...MARKETED_PLANS]).toEqual(["LITE", "STARTER", "PRO"]);
  });

  it("Starter is the one emphasised plan, and Lite really is weaker", () => {
    expect(MARKETED_PLANS.filter((plan) => PLAN_MARKETING[plan].emphasis)).toEqual(["STARTER"]);
    expect(PLAN_PRICES_PAISE.LITE).toBeLessThan(PLAN_PRICES_PAISE.STARTER);
    expect(PLAN_LIMITS.LITE.monthlyTxnCap).not.toBeNull();
    expect(PLAN_LIMITS.LITE.razorpayLinks).toBe(false);
    expect(PLAN_LIMITS.LITE.csvExport).toBe(false);
    expect(PLAN_LIMITS.LITE.analyticsDays).toBeLessThan(PLAN_LIMITS.STARTER.analyticsDays);
  });

  it.each(MARKETED_PLANS)("%s copy matches PLAN_LIMITS, prices and the trial length", (plan) => {
    const limits = PLAN_LIMITS[plan];
    const copy = PLAN_MARKETING[plan];
    const yearlyPaise = PLAN_PRICES_YEARLY_PAISE[plan]!;

    expect(copy.label).toBe(limits.label);
    expect(copy.amount).toBe(formatINRCompact(PLAN_PRICES_PAISE[plan]));
    expect(copy.price).toBe(`${formatINRCompact(PLAN_PRICES_PAISE[plan])}/mo + GST`);
    expect(copy.yearlyPrice).toBe(`${formatINRCompact(yearlyPaise)}/yr + GST`);
    expect(copy.trial).toBe(`${TRIAL_DAYS} days free`);
    expect(copy.cta).toBe(`Start ${TRIAL_DAYS} days free`);
    expect(copy.ctaNote).toBe(`No card needed. Then ${formatINRCompact(PLAN_PRICES_PAISE[plan])}/month + GST.`);

    // A limit a card doesn't repeat must be inherited unchanged from the plan below.
    expect(allBullets(plan)).toContain(
      limits.monthlyTxnCap === null
        ? "Unlimited orders and bills"
        : `${limits.monthlyTxnCap} orders and bills a month`,
    );
    expect(copy.bullets).toContain(`${limits.analyticsDays} days of sales analytics`);

    // Every number in the copy must be one PLAN_LIMITS / a price / the trial actually holds.
    const allowed = new Set([
      String(limits.monthlyTxnCap),
      String(limits.analyticsDays),
      String(limits.aiImagesPerMonth),
      String(PLAN_PRICES_PAISE[plan] / 100),
      String(yearlyPaise / 100),
      String(TRIAL_DAYS),
      String(YEARLY_MONTHS_FREE),
    ]);
    for (const n of allCopy(plan).replace(/,(?=\d{3})/g, "").match(/\d+/g) ?? []) {
      expect(allowed, `unexpected number "${n}" in ${plan} copy`).toContain(n);
    }
  });

  it("yearly saves the whole months the copy claims", () => {
    const monthly = PLAN_PRICES_PAISE.STARTER;
    const yearly = PLAN_PRICES_YEARLY_PAISE.STARTER!;
    expect(YEARLY_MONTHS_FREE).toBe(2);
    expect(12 * monthly - yearly).toBe(YEARLY_MONTHS_FREE * monthly);
    expect(PLAN_MARKETING.STARTER.yearlyNote).toBe("2 months free");
  });

  it.each(MARKETED_PLANS)("%s prices say + GST (prices exclude GST)", (plan) => {
    expect(PLAN_MARKETING[plan].price.endsWith("+ GST")).toBe(true);
    expect(PLAN_MARKETING[plan].yearlyPrice.endsWith("+ GST")).toBe(true);
    expect(PLAN_MARKETING[plan].taxNote).toBe("+ GST");
  });

  it("Starter is unlimited (matches the trial)", () => {
    expect(PLAN_LIMITS.STARTER.monthlyTxnCap).toBeNull();
  });

  it.each(MARKETED_PLANS)("%s copy never promises staff logins (maxStaff is unenforced)", (plan) => {
    expect(allCopy(plan)).not.toMatch(/staff/i);
  });

  it.each(MARKETED_PLANS)("%s copy only offers the voice languages in the picker", (plan) => {
    expect(allCopy(plan)).not.toMatch(/telugu|tamil/i);
  });

  it("leads with pre-orders, not the counter (docs/ICP.md)", () => {
    const copy = allCopy("STARTER");
    expect(copy).toMatch(/store link/i);
    expect(copy).toMatch(/pre-orders/i);
    expect(copy).not.toMatch(/stall|busy counter/i);
  });

  it("sells the agreed plans", () => {
    const row = (label: string) => PLAN_COMPARISON.find((r) => r.label === label);
    expect(row("Monthly")).toMatchObject({ lite: "₹599", starter: "₹649", pro: "₹1,149" });
    expect(row("Yearly")).toMatchObject({ lite: "₹5,990", starter: "₹6,490", pro: "₹11,490" });
    expect(row("You save yearly")).toMatchObject({ lite: "₹1,198", starter: "₹1,298", pro: "₹2,298" });
    expect(row("Yearly, per month")).toMatchObject({ lite: "₹499", starter: "₹541", pro: "₹958" });
    expect(row("Orders a month")).toMatchObject({ lite: "50", starter: "Unlimited", pro: "Unlimited" });
    expect(row("Sales analytics")).toMatchObject({ lite: "30 days", starter: "90 days", pro: "365 days" });
    expect(row("Online payments (Razorpay)")).toMatchObject({ lite: "No", starter: "Yes", pro: "Yes" });
    expect(row("Counter billing by voice")).toMatchObject({ lite: "No", starter: "Yes", pro: "Yes" });
    expect(row("Voice in Kannada")).toMatchObject({ lite: "No", starter: "Yes", pro: "Yes" });
    expect(row("CSV export of bills")).toMatchObject({ lite: "No", starter: "Yes", pro: "Yes" });
    expect(PLAN_LIMITS.LITE.aiImagesPerMonth).toBe(0);
    expect(PLAN_LIMITS.STARTER.aiImagesPerMonth).toBe(30);
    expect(PLAN_LIMITS.PRO.aiImagesPerMonth).toBe(100);
  });

  it("the yearly discount is the months free as a share of twelve", () => {
    expect(YEARLY_DISCOUNT).toBe(`${Math.floor((YEARLY_MONTHS_FREE * 1000) / 12 + 0.5) / 10}% off`);
  });

  it("only advertises AI images once the controls are on", async () => {
    expect(PLAN_COMPARISON.some((r) => /AI images/.test(r.label))).toBe(false);
    for (const plan of MARKETED_PLANS) expect(allCopy(plan)).not.toMatch(/AI image/);

    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_AI_IMAGES_ENABLED", "true");
    const on = await import("@/lib/plan-copy");
    vi.unstubAllEnvs();
    expect(on.PLAN_COMPARISON.find((r) => /AI images/.test(r.label))).toMatchObject({
      lite: "None",
      starter: "30",
      pro: "100",
    });
    expect(on.PLAN_MARKETING.LITE.bullets.join()).not.toMatch(/AI image/);
    expect(on.PLAN_MARKETING.STARTER.bullets).toContain("30 AI images a month");
    expect(on.PLAN_MARKETING.PRO.bullets).toContain("100 AI images a month");
  });

  it.each(MARKETED_PLANS)("%s card says which plan it builds on, and repeats none of its bullets", (plan) => {
    const base = basePlanOf(plan);
    const copy = PLAN_MARKETING[plan];
    if (base === null) {
      expect(copy.includes).toBeNull();
      return;
    }
    expect(copy.includes).toBe(`Everything in ${PLAN_LIMITS[base].label}, plus:`);
    for (const b of copy.bullets) expect(allBullets(base)).not.toContain(b);
  });

  it("an inherited orders limit really is the same", () => {
    // Pro doesn't repeat "Unlimited orders and bills": that holds only while Starter's cap is Pro's.
    expect(PLAN_LIMITS.PRO.monthlyTxnCap).toBe(PLAN_LIMITS.STARTER.monthlyTxnCap);
  });

  it("Starter mentions CSV iff PLAN_LIMITS.STARTER.csvExport", () => {
    expect(/csv/i.test(allCopy("STARTER"))).toBe(PLAN_LIMITS.STARTER.csvExport);
  });
});

describe("TRIAL_THEN_NOTE", () => {
  it("anchors on the cheapest plan, not Starter", () => {
    const cheapest = Math.min(...MARKETED_PLANS.map((p) => PLAN_PRICES_PAISE[p]));
    expect(PLANS_FROM).toBe(formatINRCompact(cheapest));
    expect(TRIAL_THEN_NOTE).toBe(
      `No card needed. Try Starter free, then pick any plan from ${formatINRCompact(cheapest)}/month + GST.`,
    );
  });
});

describe("TRIAL_END_NOTE", () => {
  it("says the trial is on Starter and that nothing is charged when it ends", () => {
    expect(TRIAL_END_NOTE).toBe(
      `Every store starts with ${TRIAL_DAYS} days free on Starter, no card needed. Nothing is charged when it ends: you pick Lite, Starter or Pro, monthly or yearly.`,
    );
  });
});

describe("EVERY_PLAN_INCLUDES", () => {
  it("names only what no plan gate holds back (no staff, voice languages in the picker, no dark features)", () => {
    expect(everyPlanCopy).not.toMatch(/staff/i);
    expect(everyPlanCopy).not.toMatch(/telugu|tamil|kannada/i); // Kannada is Starter and up
    expect(everyPlanCopy).not.toMatch(/AI image/i); // NEXT_PUBLIC_AI_IMAGES_ENABLED, and capped per plan
    expect(everyPlanCopy).not.toMatch(/\bsizes?\b/i); // ITEM_VARIANTS_ENABLED is off
    expect(everyPlanCopy).not.toMatch(/razorpay|cashfree|online payment/i); // razorpayLinks is Starter and up
    expect(everyPlanCopy).not.toMatch(/csv|unlimited/i);
  });

  it("every number in it is a real limit", () => {
    for (const n of everyPlanCopy.match(/\d+/g) ?? []) expect(n).toBe(String(MAX_ITEM_PHOTOS));
  });

  it("lists nothing a plan card already lists", () => {
    const cards = new Set(MARKETED_PLANS.flatMap((plan) => PLAN_MARKETING[plan].bullets));
    for (const item of EVERY_PLAN_INCLUDES.flatMap((g) => g.items)) expect(cards.has(item)).toBe(false);
  });

  it("the comparison table points to it instead of repeating it", () => {
    const row = PLAN_COMPARISON.find((r) => /Every plan includes/.test(r.label));
    expect(row).toMatchObject({ lite: "Yes", starter: "Yes", pro: "Yes" });
    expect(PLAN_COMPARISON.map((r) => r.label)).not.toContain("Store link");
  });
});
