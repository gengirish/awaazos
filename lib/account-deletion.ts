/**
 * Deleting your own account (DPDP right to erasure): the rules the Settings
 * dialog and `DELETE /api/me` share. Client-safe, no Prisma. Database side in
 * `lib/account-deletion-server.ts`.
 *
 * What goes:
 * - the signed-in User, and with it every StaffMember row (cascade);
 * - every store where they are the only active OWNER, with all its data
 *   (cascade), its platform subscription (cancelled at Razorpay first) and
 *   its photos and payment screenshots in Vercel Blob (after the commit);
 * - a store that has another active OWNER stays; only this login leaves it.
 *
 * The dialog asks the person to type a phrase before the button works: the
 * name of the first store that goes, or the word "delete" when none does.
 */

export type DeletedStore = { id: string; name: string };

export const ACCOUNT_DELETE_WORD = "delete";

/** What the person types to confirm. */
export function deletionConfirmPhrase(stores: readonly DeletedStore[]): string {
  const name = stores[0]?.name.trim();
  return name ? name : ACCOUNT_DELETE_WORD;
}

function normalise(s: string): string {
  return s.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Case and extra spaces don't matter; anything else does. */
export function confirmPhraseMatches(typed: string, phrase: string): boolean {
  const want = normalise(phrase);
  return want.length > 0 && normalise(typed) === want;
}

/** "Sam Store", "Sam Store and Moti Lane", "A, B and C". */
export function storeNameList(stores: readonly DeletedStore[]): string {
  const names = stores.map((s) => s.name.trim() || "your store");
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The dialog's one paragraph on what is removed. */
export function deletionSummary(stores: readonly DeletedStore[]): string {
  if (stores.length === 0) {
    return "This deletes your login. Your store stays: its other owner keeps it, with all its orders and bills.";
  }
  const which = stores.length === 1 ? "its" : "their";
  return (
    `This deletes your login and ${storeNameList(stores)}, with ${which} items, orders, pre-orders, bills, ` +
    `photos and settings. The store link stops working. This can't be undone.`
  );
}

/** Razorpay states in which a subscription can still charge, so deletion cancels it first. */
export const CANCELLABLE_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set([
  "created",
  "authenticated",
  "active",
  "pending",
  "halted",
  "paused",
]);
