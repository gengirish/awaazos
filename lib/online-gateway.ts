/**
 * The two gateways a store's online payments can go through (lib/online-payment.ts
 * decides which one a store uses). Pure and client-safe: screens import this.
 */

export type OnlineGateway = "razorpay" | "cashfree";

/** How screens name each gateway ("Refund from Cashfree", "secured by Razorpay"). */
export const ONLINE_GATEWAY_NAME: Record<OnlineGateway, string> = { razorpay: "Razorpay", cashfree: "Cashfree" };

export function onlineGatewayName(gateway: OnlineGateway | null | undefined): string {
  return ONLINE_GATEWAY_NAME[gateway ?? "razorpay"];
}
