/**
 * `/compare/counter-billing`: AwaazDo next to the billing a shop counter is usually offered
 * (restaurant POS software, a card machine, a UPI speaker).
 *
 * Rules:
 * 1. A competitor's price or feature is stated only from that company's own public page, listed in
 *    `COMPARE_SOURCES`, and only as of `COMPARE_CHECKED_ON`. No official figure → "on request" or
 *    "not listed", never a number from a third-party site or a press report.
 * 2. Our own prices come from `lib/plan-copy.ts` / `lib/subscription.ts`, never a literal here.
 * 3. The page says where the others win (`CHOOSE_OTHERS`). Keep it when you change the rest: a
 *    comparison that only flatters us is not believed, and naming competitors is fair only if true.
 * 4. Recheck every competitor line at least every 90 days and move `COMPARE_CHECKED_ON` with it.
 * 5. Money is integer paise.
 */
import { BRAND_NAME } from "@/lib/brand";
import { formatINRCompact } from "@/lib/currency";
import { PLAN_LIMITS, TRIAL_DAYS } from "@/lib/constants";
import { subscriptionBasePaise } from "@/lib/subscription";

/** The day every competitor line below was last checked against its source (YYYY-MM-DD, IST). */
export const COMPARE_CHECKED_ON = "2026-12-22";

export type CompareColumnId = "us" | "restaurant" | "card" | "speaker";

export type CompareColumn = {
  id: CompareColumnId;
  name: string;
  /** Products of this kind, as examples. */
  examples: string;
};

export type CompareRow = { label: string; cells: Record<CompareColumnId, string> };

export type CompareSource = { name: string; url: string; note: string };

export type CompareReason = { title: string; detail: string };

// Razorpay POS, Android Smart POS monthly plan (razorpay.com/blog/pos-machine-charges, 08/01/2026).
const RAZORPAY_SMART_POS_SETUP_PAISE = 100_000;
const RAZORPAY_SMART_POS_MONTHLY_PAISE = 42_500;
const RAZORPAY_SMART_POS_LIFETIME_PAISE = 779_900;

const STARTER = PLAN_LIMITS.STARTER.label;
const STARTER_MONTHLY = formatINRCompact(subscriptionBasePaise("STARTER", "monthly"));
const STARTER_YEARLY = formatINRCompact(subscriptionBasePaise("STARTER", "yearly"));

export const COMPARE_COLUMNS: readonly CompareColumn[] = [
  { id: "us", name: BRAND_NAME, examples: "Phone app and online store" },
  { id: "restaurant", name: "Restaurant POS software", examples: "e.g. Petpooja" },
  { id: "card", name: "Card machine", examples: "e.g. Razorpay POS, Pine Labs" },
  { id: "speaker", name: "UPI speaker", examples: "e.g. PhonePe, Paytm" },
];

export const COMPARE_ROWS: readonly CompareRow[] = [
  {
    label: "What it does",
    cells: {
      us: "Bills at the counter and runs your own online store",
      restaurant: "Billing, kitchen screens and Zomato and Swiggy orders for restaurants",
      card: "Takes card and UPI payments on its own device",
      speaker: "Calls out each UPI payment as it arrives",
    },
  },
  {
    label: "Price",
    cells: {
      us: `${STARTER_MONTHLY} a month or ${STARTER_YEARLY} a year on ${STARTER}, plus GST. First ${TRIAL_DAYS} days free`,
      restaurant: "On request: Petpooja’s pricing page asks you to book a demo",
      card: `Razorpay Smart POS: ${formatINRCompact(RAZORPAY_SMART_POS_SETUP_PAISE)} setup + ${formatINRCompact(
        RAZORPAY_SMART_POS_MONTHLY_PAISE,
      )} a month, or ${formatINRCompact(RAZORPAY_SMART_POS_LIFETIME_PAISE)} once, plus GST. Pine Labs: on request`,
      speaker: "A monthly rent, set by the provider",
    },
  },
  {
    label: "Hardware",
    cells: {
      us: "Your own phone or tablet",
      restaurant: "Your phone, tablet or computer, with most kinds of printer",
      card: "The provider’s card machine",
      speaker: "The provider’s speaker",
    },
  },
  {
    label: "Bill by voice in Kannada, Hindi or English",
    cells: {
      us: `Yes, on ${STARTER} and ${PLAN_LIMITS.PRO.label}`,
      restaurant: "Not listed",
      card: "Not listed",
      speaker: "No: it announces payments, it doesn’t make bills",
    },
  },
  {
    label: "Your own online store and pre-orders",
    cells: {
      us: "Yes: one link for your Instagram bio and WhatsApp",
      restaurant: "Zomato and Swiggy orders; a restaurant website is an add-on",
      card: "No",
      speaker: "No",
    },
  },
  {
    label: "Card payments",
    cells: {
      us: "No: add a card machine if you need one",
      restaurant: "Not listed",
      card: "Yes. Razorpay: 1.10% to 1.85% + GST on credit cards",
      speaker: "Not listed",
    },
  },
  {
    label: "Zomato and Swiggy orders",
    cells: { us: "No", restaurant: "Yes", card: "No", speaker: "No" },
  },
  {
    label: "Kitchen screen",
    cells: {
      us: "No: it prints or sends the customer’s bill",
      restaurant: "Yes, a kitchen display system",
      card: "No",
      speaker: "No",
    },
  },
  {
    label: "When the internet drops",
    cells: {
      us: "Keeps billing on the phone and sends the sales once you’re back online",
      restaurant: "Not listed",
      card: "Needs a network to take a payment",
      speaker: "Needs a network",
    },
  },
];

/** Where another option is the better choice. Rule 3: keep this. */
export const CHOOSE_OTHERS: readonly CompareReason[] = [
  {
    title: "Many of your customers pay by card",
    detail: `Only a card machine takes cards. ${BRAND_NAME} doesn’t, so pair it with one.`,
  },
  {
    title: "You sell on Zomato and Swiggy",
    detail: `Restaurant POS software brings those orders onto one screen. ${BRAND_NAME} doesn’t connect to them.`,
  },
  {
    title: "Your kitchen works from tickets for many tables",
    detail: `Restaurant software sends orders to a kitchen screen. ${BRAND_NAME} makes the customer’s bill.`,
  },
];

export const CHOOSE_US: readonly CompareReason[] = [
  {
    title: "Most of your bills are small and paid by UPI",
    detail: `No device to rent, and ${BRAND_NAME} takes no cut: UPI goes straight to your own bank account.`,
  },
  {
    title: "Your customers find you on Instagram or WhatsApp",
    detail: "Your own store link and pre-orders with a cut-off, with no commission on any order.",
  },
  {
    title: "Your staff should bill fast in their own language",
    detail: "By voice or by tap in Kannada, Hindi or English, on the phone already at the counter.",
  },
];

/** Rule 1: every competitor statement above comes from one of these. */
export const COMPARE_SOURCES: readonly CompareSource[] = [
  {
    name: "Petpooja pricing",
    url: "https://www.petpooja.com/poss/pricing",
    note: "No price shown; plans, hardware, add-ons and kitchen display listed",
  },
  {
    name: "Razorpay POS machine charges",
    url: "https://razorpay.com/blog/pos-machine-charges/",
    note: "Setup, rent and credit card charges, dated 08/01/2026",
  },
];

/** Products named in the table that publish no rate card we could find. */
export const NO_PUBLIC_PRICE: readonly string[] = ["Pine Labs", "PhonePe SmartSpeaker", "Paytm Soundbox"];
