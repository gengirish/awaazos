/**
 * Cashfree JS SDK (v3) loader for the storefront "Pay online" button on a
 * Connect Cashfree store. Client-only. Loaded on the first tap, not on page load,
 * like Razorpay's checkout.js (lib/razorpay-checkout.ts). The CSP in
 * next.config.mjs allows its origin.
 *
 * `checkout()` resolves once: `paymentDetails` when Cashfree took the payment,
 * `error` when it failed or the buyer closed the window (Cashfree doesn't tell
 * the two apart), `redirect` when it left the page (not with `_modal`).
 */

const SDK_SRC = "https://sdk.cashfree.com/js/v3/cashfree.js";

export type CashfreeCheckoutResult = {
  error?: { message?: string; code?: string; type?: string };
  redirect?: boolean;
  paymentDetails?: { paymentMessage?: string };
};

export type CashfreeInstance = {
  checkout: (opts: { paymentSessionId: string; redirectTarget: "_modal" | "_self" }) => Promise<CashfreeCheckoutResult>;
};

declare global {
  interface Window {
    Cashfree?: (opts: { mode: "sandbox" | "production" }) => CashfreeInstance;
  }
}

let loading: Promise<void> | null = null;

export function loadCashfreeSdk(): Promise<void> {
  if (typeof window === "undefined") return Promise.reject(new Error("client only"));
  if (window.Cashfree) return Promise.resolve();
  if (loading) return loading;
  loading = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SDK_SRC;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error("cashfree sdk failed to load"));
    };
    document.head.appendChild(script);
  });
  return loading;
}
