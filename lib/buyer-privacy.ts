/**
 * The privacy notice a buyer sees where they give their details (DPDP Act s. 5).
 *
 * The store is responsible for a buyer's order details (the Data Fiduciary); we
 * hold them for the store as its processor (Terms, "Buyers' personal data").
 * So the line names the store, says what it gets and why, and links to the
 * buyers' part of the Privacy Policy. Buyer pages never link to our support
 * (a buyer's contact is the store); this privacy link is the one exception.
 *
 * Pure and client-safe.
 */

/** The buyers' section of the Privacy Policy (`id="buyers"` on that page). */
export const BUYER_PRIVACY_HREF = "/legal/privacy#buyers";

/** The link's words, the same at checkout and on the account page. */
export const BUYER_PRIVACY_LINK_TEXT = "How your details are used";

/**
 * One sentence: who gets the buyer's details, which ones, and what for.
 * `delivery` adds the address, which only a delivery order asks for.
 */
export function buyerDetailsNotice(storeName: string | null | undefined, delivery: boolean): string {
  const store = storeName?.trim() || "The store";
  const details = delivery ? "name, phone number and address" : "name and phone number";
  return `${store} gets your ${details} to prepare this order and contact you about it.`;
}
