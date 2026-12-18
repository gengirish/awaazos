/**
 * The few instant-demo-store (/try) constants client components need, kept apart
 * from lib/try-store.ts so a form doesn't ship the fixture presets and model rules.
 */
export const TRY_CATEGORIES = ["kitchen", "jewellery", "clothing", "other"] as const;

/** The Turnstile action the /try widget renders with; the server accepts no other. */
export const TRY_TURNSTILE_ACTION = "try_store";
export type TryCategory = (typeof TRY_CATEGORIES)[number];

/** What the picker shows for each choice. */
export const TRY_CATEGORY_LABEL: Record<TryCategory, string> = {
  kitchen: "Home kitchen",
  jewellery: "Jewellery",
  clothing: "Clothing",
  other: "Other",
};

export const TRY_PROMPT_MIN = 10;
export const TRY_PROMPT_MAX = 600;

/** Stores one IP may make in 24 h (PRD R9); lib/ratelimit.ts tryStoreRateLimit enforces it. */
export const TRY_PER_IP_PER_DAY = 5;

/** The highest price on a /try store, in whole rupees: the model's suggestions and the seller's own edits. */
export const TRY_MAX_RUPEES = 100_000;

/** The example descriptions /try offers under the box, per category: tap one to fill it in. */
export const TRY_EXAMPLES: Record<TryCategory, readonly string[]> = {
  kitchen: [
    "I bake eggless cakes and brownies in Kondapur. Chocolate truffle cake ₹650 for 500 g. Orders close Friday.",
    "Home-style Andhra meals in Vijayawada: veg thali ₹180, chicken biryani ₹250. Order by 10 am for lunch.",
    "Weekend snack boxes from my kitchen in Pune: chakli ₹220, shankarpali ₹180, besan ladoo ₹300 for 500 g.",
  ],
  jewellery: [
    "Handmade oxidised silver jhumkas and chokers, ₹350 to ₹1,200. New pieces every Sunday.",
    "Beaded bracelets and anklets made to order in Bengaluru, ₹250 each, ready in 5 days.",
    "Temple jewellery sets for weddings, ₹1,800 to ₹4,500. Pre-orders close Wednesday.",
  ],
  clothing: [
    "Hand-block printed cotton kurtis, sizes S to XL, ₹1,200 each. Pre-orders close Wednesday.",
    "Kids' cotton frocks and rompers, 1 to 6 years, ₹550 to ₹800. New batch every month.",
    "Handloom sarees from Pochampally, ₹3,500 to ₹7,000, with a free fall and pico.",
  ],
  other: [
    "Homemade herbal hair oil ₹450 a bottle and ubtan ₹300, made fresh every week in Hyderabad.",
    "Hand-poured soy candles in jars, ₹400 each, gift boxes of 3 for ₹1,100. Orders close Thursday.",
    "Crochet keychains and coasters made to order, ₹150 to ₹600, ready in a week.",
  ],
};

/**
 * What /try shows when POST /api/try-store didn't make a store. Refusals carry their own
 * `message` (lib/try-store.ts TRY_REFUSAL_MESSAGE); the rest are mapped by status here.
 */
export function tryErrorMessage(status: number, body: { error?: string; message?: string }): string {
  if (typeof body.message === "string" && body.message) return body.message;
  if (status === 429) return `You've made ${TRY_PER_IP_PER_DAY} demo stores today. Keep one to carry on, or come back tomorrow.`;
  if (body.error === "turnstile_failed") return "We couldn't check this browser. Reload the page and try again.";
  if (status === 400) return "Please check your description and try again.";
  if (status === 404 || status === 503) return "Making stores isn't available right now. Please try again later.";
  return "Something went wrong making your store. Please try again.";
}

/** What /try/keep shows when POST /api/try-store/keep didn't keep the store. */
export function keepErrorMessage(status: number, body: { error?: string; reason?: string }): string {
  switch (body.error) {
    case "email_in_use":
      return "There's already an account with this email. Sign in to add this store to it.";
    case "not_allowed":
      return "This account can't keep a store. Sign in with your own account.";
    case "weak_password":
      return body.reason || "Choose a stronger password.";
    case "signed_out":
      return "You've been signed out. Sign in again to add this store.";
    case "not_found":
      return "This store can't be kept from here. It may have expired, been kept already, or been made on another phone.";
  }
  if (status === 400) return "Check your name, email and password, and tick the box to confirm you're 18 or older.";
  if (status === 429) return "Too many tries from this connection. Please wait a few minutes and try again.";
  if (status === 404) return "Keeping stores isn't available right now. Please try again later.";
  return "Something went wrong keeping your store. Please try again.";
}

/** What /try/edit shows when POST /api/try-store/edit didn't save the changes. */
export function editErrorMessage(status: number, body: { error?: string }): string {
  switch (body.error) {
    case "name_required":
      return "Give your store a name.";
    case "name_contact":
      return "Leave phone numbers, emails and links out of the store name. Buyers reach you through the store.";
    case "name_brand":
      return "Use your own store's name, not another brand's.";
    case "bad_price":
      return `Prices are whole rupees, from ₹1 to ₹${TRY_MAX_RUPEES.toLocaleString("en-IN")}.`;
    case "unknown_item":
      return "Your store changed while you were editing. Reload the page and try again.";
    case "not_found":
      return "This store can't be changed from here. It may have expired, been kept already, or been made on another phone.";
  }
  if (status === 400) return "Check the store name and prices, and try again.";
  if (status === 429) return "Too many changes from this connection. Please wait a minute and try again.";
  if (status === 404) return "Changing stores isn't available right now. Please try again later.";
  return "Something went wrong saving your changes. Please try again.";
}
