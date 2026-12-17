/**
 * The few instant-demo-store (/try) constants client components need, kept apart
 * from lib/try-store.ts so a form doesn't ship the fixture presets and model rules.
 */
export const TRY_CATEGORIES = ["kitchen", "jewellery", "clothing", "other"] as const;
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
