import { BRAND_NAME } from "@/lib/brand";
import type { ConnectReturn } from "@/lib/razorpay-connect";

/**
 * "Connect Cashfree" links and outcomes. Pure, client-safe. The flow is the one
 * Connect Razorpay uses (lib/razorpay-connect.ts): full-page navigation from
 * Settings → Payments or setup, to Cashfree and back, with a fixed return name
 * (`?return=onboarding`), never a URL. The way back carries `?cashfree=<outcome>`.
 */

export const CASHFREE_CONNECT_PATH = "/api/vendor/payments/cashfree/connect";

/** The link that starts Connect Cashfree from `ret` (null: Settings → Payments). */
export function cashfreeConnectHref(ret: ConnectReturn | null = null): string {
  return ret ? `${CASHFREE_CONNECT_PATH}?return=${ret}` : CASHFREE_CONNECT_PATH;
}

/** Outcome codes the callback sends back with, and what the seller is told. */
const OUTCOMES: Record<string, { text: string; ok: boolean }> = {
  connected: { text: "Cashfree connected. Customers can now pay online.", ok: true },
  connected_inactive: {
    text: "Cashfree is linked, but your Cashfree account isn't activated yet. Finish activating it on Cashfree, and customers can pay online once it is.",
    ok: true,
  },
  denied: { text: "You cancelled on Cashfree, so nothing changed.", ok: false },
  expired: {
    text: "That link expired or was opened in another browser. Tap Connect Cashfree again.",
    ok: false,
  },
  upgrade: { text: "Online payments are on the Starter plan.", ok: false },
  owner_only: { text: "Only the owner of this store can connect Cashfree.", ok: false },
  demo_store: { text: "This is a demo store. Payments can be connected once the owner claims it.", ok: false },
  unavailable: { text: `Connect Cashfree isn't switched on for ${BRAND_NAME} yet.`, ok: false },
  error: { text: "Couldn't connect to Cashfree. Please try again in a minute.", ok: false },
};

/** What to show for `?cashfree=<code>`; an unknown code reads as a failed connect. */
export function cashfreeOutcomeMessage(code: string): { text: string; ok: boolean } {
  return Object.hasOwn(OUTCOMES, code) ? OUTCOMES[code]! : OUTCOMES.error!;
}
