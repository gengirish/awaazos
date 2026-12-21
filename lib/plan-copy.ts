/**
 * Marketing copy for the plan we sell — the ONE place tier text lives.
 *
 * Rendered by the landing teaser (`components/marketing/PricingTeaser.tsx`) and
 * the pricing page (`app/(marketing)/pricing/page.tsx`). Numbers are derived
 * from `PLAN_LIMITS`, the price constants and `TRIAL_DAYS` so copy cannot
 * drift from what the gates enforce; `lib/__tests__/plan-copy.test.ts` checks it.
 *
 * Rules:
 * - A `TRIAL_DAYS`-day free trial with Starter limits, then Lite, Starter or Pro,
 *   monthly or yearly (docs/RAZORPAY_SUBSCRIPTIONS_PLAN.md). FREE is not
 *   marketed — it stays in `PLAN_LIMITS` only for vendors who signed up before
 *   the trial existed.
 * - Starter is the plan we want chosen (the decoy effect). Lite sits just under
 *   its price with far less, and Pro well above it with little more. All three
 *   are real plans and the copy states their limits plainly. Everything else on
 *   the marketing surface (the trial, `cta`, `ctaNote`) quotes Starter.
 * - Prices exclude GST (`GST_BPS`); every paid price says "+ GST".
 * - Only advertise what ships. No "staff logins" until invites exist and
 *   `maxStaff` is enforced (TODO.md §2). AI images appear only once the
 *   controls are on (`AI_IMAGES_ENABLED`).
 * - Lead with pre-orders (store link, drops, UPI, the orders board): the
 *   customer is an Instagram home kitchen (docs/ICP.md). Counter billing is
 *   one line, not the pitch.
 * - Voice is English, Hindi & Kannada — te/ta are dormant (`VOICE_LANGUAGES`).
 * - A card lists only what its plan adds: Lite the basics, Starter and Pro
 *   "Everything in <plan below>, plus" (`includes`). What no plan gate touches is
 *   listed once, in `EVERY_PLAN_INCLUDES`, under the cards.
 * - `cta` is the ONE sign-up label on the marketing and sign-up surfaces.
 * - ENTERPRISE is not sold; it stays off the marketing surface.
 */
import type { Plan } from "@prisma/client";

import { AI_IMAGES_ENABLED } from "@/lib/ai-image-types";
import { PLAN_LIMITS, PLAN_RANK, TRIAL_DAYS } from "@/lib/constants";
import { formatINRCompact } from "@/lib/currency";
import { MAX_ITEM_PHOTOS } from "@/lib/item-photos";
import { subscriptionBasePaise } from "@/lib/subscription";

/** Tiers shown on the marketing surface, in display order. FREE and PRO stay hidden. */
export const MARKETED_PLANS = ["LITE", "STARTER", "PRO"] as const satisfies readonly Plan[];
export type MarketedPlan = (typeof MARKETED_PLANS)[number];

export type PlanMarketing = {
  /** Display name, e.g. "Starter". */
  label: string;
  /** "₹649/mo + GST". */
  price: string;
  /** Just the monthly amount: "₹649". */
  amount: string;
  /** Billing period suffix for `amount`. */
  period: "/mo";
  /** Prices exclude GST (`GST_BPS`). */
  taxNote: "+ GST";
  /** "₹4,990/yr + GST". */
  yearlyPrice: string;
  /** Why yearly is worth it: "2 months free". */
  yearlyNote: string;
  /** What a year saves against twelve monthly payments: "₹1,298". */
  yearlySaving: string;
  /** The yearly price spread over twelve months, to the nearest rupee: "₹541". */
  yearlyPerMonth: string;
  /** "30 days free". */
  trial: string;
  /** The one sign-up call to action: "Start 30 days free". */
  cta: string;
  /** Line shown beside the CTA: "No card needed. Then ₹649/month + GST." */
  ctaNote: string;
  /** One line for the landing-page teaser card. */
  teaser: string;
  /** Short tagline above the bullets on the pricing-page card (no numbers — those live in bullets). */
  summary: string;
  /** "Everything in Lite, plus:" above the bullets of a plan that builds on another; null on Lite. */
  includes: string | null;
  /** Feature bullets for the pricing-page card: what this plan adds. */
  bullets: string[];
  /** Visually emphasised tier. */
  emphasis: boolean;
  /** Short label on the emphasised tier's card. */
  badge: string | null;
};

function billsPerMonth(plan: Plan): string {
  const cap = PLAN_LIMITS[plan].monthlyTxnCap;
  return cap === null ? "Unlimited orders and bills" : `${cap} orders and bills a month`;
}

function analyticsDays(plan: Plan): string {
  return `${PLAN_LIMITS[plan].analyticsDays} days of sales analytics`;
}

function aiImageBullets(plan: Plan): string[] {
  const images = PLAN_LIMITS[plan].aiImagesPerMonth;
  return AI_IMAGES_ENABLED && images > 0 ? [`${images} AI images a month`] : [];
}

const STARTER_MONTHLY_PAISE = subscriptionBasePaise("STARTER", "monthly");
const STARTER_YEARLY_PAISE = subscriptionBasePaise("STARTER", "yearly");
const STARTER_CSV = PLAN_LIMITS.STARTER.csvExport;

function amountOf(plan: MarketedPlan): string {
  return formatINRCompact(subscriptionBasePaise(plan, "monthly"));
}

/** Display only: nobody is charged this. Whole rupees, in integer paise. */
function yearlyPerMonthPaise(plan: MarketedPlan): number {
  const paise = Math.floor(subscriptionBasePaise(plan, "yearly") / 12);
  return Math.floor((paise + 50) / 100) * 100;
}

/** The fields every tier words the same way. */
function priceCopy(plan: MarketedPlan) {
  const amount = amountOf(plan);
  return {
    label: PLAN_LIMITS[plan].label,
    amount,
    period: "/mo" as const,
    taxNote: "+ GST" as const,
    price: `${amount}/mo + GST`,
    yearlyPrice: `${formatINRCompact(subscriptionBasePaise(plan, "yearly"))}/yr + GST`,
    yearlyNote: `${YEARLY_MONTHS_FREE} months free`,
    yearlySaving: formatINRCompact(12 * subscriptionBasePaise(plan, "monthly") - subscriptionBasePaise(plan, "yearly")),
    yearlyPerMonth: formatINRCompact(yearlyPerMonthPaise(plan)),
    trial,
    cta: `Start ${trial}`,
    ctaNote: `No card needed. Then ${amount}/month + GST.`,
  };
}

/** Whole months of the monthly price that paying yearly saves. */
export const YEARLY_MONTHS_FREE = Math.floor(
  (12 * STARTER_MONTHLY_PAISE - STARTER_YEARLY_PAISE) / STARTER_MONTHLY_PAISE,
);

/** The same two months, as a share of twelve. */
export const YEARLY_DISCOUNT = "16.7% off";

const trial = `${TRIAL_DAYS} days free`;

export const PLAN_MARKETING: Record<MarketedPlan, PlanMarketing> = {
  LITE: {
    ...priceCopy("LITE"),
    teaser: `For your first few orders: ${billsPerMonth("LITE").toLowerCase()}, UPI or pay on delivery, and ${analyticsDays("LITE")}.`,
    summary: "Try pre-orders with your first buyers.",
    includes: null,
    bullets: [
      "Your own store link for your Instagram bio and WhatsApp",
      "Pre-orders with a cut-off and stock limits",
      "UPI payments you confirm, or pay on delivery",
      "One orders board, a prep sheet and order alerts on your phone",
      "Receipts you send from your own WhatsApp",
      billsPerMonth("LITE"),
      analyticsDays("LITE"),
    ],
    emphasis: false,
    badge: null,
  },
  STARTER: {
    ...priceCopy("STARTER"),
    teaser: `${trial}, no card needed. Your store link, pre-orders with a cut-off, UPI orders on one board, receipts on WhatsApp, and ${billsPerMonth("STARTER").toLowerCase()}.`,
    summary: "Run your store every day, with no limit on orders.",
    includes: `Everything in ${PLAN_LIMITS.LITE.label}, plus:`,
    bullets: [
      billsPerMonth("STARTER"),
      "Online payments into your own Razorpay account, marked paid by themselves",
      "Counter billing by voice in English, Hindi and Kannada",
      analyticsDays("STARTER"),
      ...(STARTER_CSV ? ["CSV export of your bills"] : []),
      ...aiImageBullets("STARTER"),
    ],
    emphasis: true,
    badge: "Best value",
  },
  PRO: {
    ...priceCopy("PRO"),
    teaser: `Everything in ${PLAN_LIMITS.STARTER.label}, with ${analyticsDays("PRO")} and a larger AI voice allowance.`,
    summary: "For a store that wants its whole year in one place.",
    includes: `Everything in ${PLAN_LIMITS.STARTER.label}, plus:`,
    bullets: [
      analyticsDays("PRO"),
      "The largest voice allowance, for busy counters and big menus",
      ...aiImageBullets("PRO"),
    ],
    emphasis: false,
    badge: null,
  },
};

/**
 * What every plan has, Lite included: nothing here is behind a plan gate. Listed
 * once under the cards so they show only what differs. Only what ships with no
 * flag: sizes and colours (`ITEM_VARIANTS_ENABLED`) and AI images stay off until
 * they are on for everyone. No staff logins (see the rules above).
 */
export type IncludedGroup = { title: string; items: string[] };

export const EVERY_PLAN_INCLUDES: IncludedGroup[] = [
  {
    title: "Your store",
    items: [
      `A page for every item, with up to ${MAX_ITEM_PHOTOS} photos and a link to share`,
      "Categories, search and your own colour, banner, logo and background",
      "Buyers can add your store to their Home Screen, like an app",
      "A QR card for your store, and a share link and Instagram story image for each pre-order",
      "Your WhatsApp group or channel on your store",
    ],
  },
  {
    title: "Taking orders",
    items: [
      "Everyday orders from your menu or product list, as well as pre-orders",
      "Pickup and delivery times, delivery areas and their fees",
      "Offers: a sale price, buy-more plans, a free gift, a minimum order",
      "Buyer accounts, and order again from a past order",
      "Ratings from your buyers",
    ],
  },
  {
    title: "Getting orders out",
    items: [
      "Accept, mark paid or mark ready many orders at once",
      "A prep or packing sheet for each day, with who gets what",
      "New orders read out loud as they come in",
      "A link for your delivery rider, sent on WhatsApp",
      "A WhatsApp message to the buyer at every step",
      "Your orders as a sheet for Excel",
    ],
  },
  {
    title: "Your numbers",
    items: [
      "Stock for each item, and stock you buy in",
      "Cost price, expenses and the profit you kept",
    ],
  },
  {
    title: "Build by voice",
    items: ["Say your menu or a pre-order in English or Hindi, and it is typed out for you"],
  },
];

export type ComparisonRow = { label: string; lite: string; starter: string; pro: string };

function yesNo(value: boolean): string {
  return value ? "Yes" : "No";
}

function comparisonRow(label: string, value: (plan: MarketedPlan) => string): ComparisonRow {
  return { label, lite: value("LITE"), starter: value("STARTER"), pro: value("PRO") };
}

/** The side-by-side table on the pricing page. Limits come from `PLAN_LIMITS`, so it can't promise what the gates refuse. */
export const PLAN_COMPARISON: ComparisonRow[] = [
  comparisonRow("Monthly", (plan) => PLAN_MARKETING[plan].amount),
  comparisonRow("Yearly", (plan) => formatINRCompact(subscriptionBasePaise(plan, "yearly"))),
  comparisonRow("You save yearly", (plan) => PLAN_MARKETING[plan].yearlySaving),
  comparisonRow("Yearly, per month", (plan) => PLAN_MARKETING[plan].yearlyPerMonth),
  comparisonRow("Orders a month", (plan) => String(PLAN_LIMITS[plan].monthlyTxnCap ?? "Unlimited")),
  comparisonRow("Sales analytics", (plan) => `${PLAN_LIMITS[plan].analyticsDays} days`),
  ...(AI_IMAGES_ENABLED
    ? [comparisonRow("AI images a month", (plan) => String(PLAN_LIMITS[plan].aiImagesPerMonth || "None"))]
    : []),
  comparisonRow("Online payments (Razorpay)", (plan) => yesNo(PLAN_LIMITS[plan].razorpayLinks)),
  comparisonRow("Counter billing by voice", (plan) => yesNo(PLAN_LIMITS[plan].voiceBilling)),
  // Kannada records audio for /api/ai/transcribe, which is requirePlan(STARTER).
  comparisonRow("Voice in Kannada", (plan) => yesNo(PLAN_RANK[plan] >= PLAN_RANK.STARTER)),
  comparisonRow("CSV export of bills", (plan) => yesNo(PLAN_LIMITS[plan].csvExport)),
  comparisonRow("Everything under “Every plan includes”", () => "Yes"),
];

/** The cheapest marketed plan's monthly price before GST, for "from ₹X" lines. */
export const PLANS_FROM = formatINRCompact(
  Math.min(...MARKETED_PLANS.map((plan) => subscriptionBasePaise(plan, "monthly"))),
);

/**
 * Beside the sign-up call to action on the landing page and the sign-up form:
 * "No card needed. Try Starter free, then pick any plan from ₹599/month + GST."
 * The trial runs on Starter, then the seller picks any plan, so the anchor is the
 * cheapest one. The note names Starter so "from ₹599" can't read as the price of
 * the plan being tried.
 */
export const TRIAL_THEN_NOTE = `No card needed. Try ${PLAN_LIMITS.STARTER.label} free, then pick any plan from ${PLANS_FROM}/month + GST.`;

/**
 * What happens when the trial ends, said where the plans are listed. Nothing is
 * charged by itself (there is no card on file): the store stops taking new orders
 * until the seller subscribes (`billingAccess` → `locked`).
 */
const MARKETED_LABELS = MARKETED_PLANS.map((plan) => PLAN_LIMITS[plan].label);
export const TRIAL_END_NOTE = `Every store starts with ${trial} on ${PLAN_LIMITS.STARTER.label}, no card needed. Nothing is charged when it ends: you pick ${MARKETED_LABELS.slice(0, -1).join(", ")} or ${MARKETED_LABELS[MARKETED_LABELS.length - 1]}, monthly or yearly.`;
