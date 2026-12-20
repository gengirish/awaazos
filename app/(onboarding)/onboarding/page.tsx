import { PLAN_LIMITS } from "@/lib/constants";
import { prisma } from "@/lib/prisma";
import { CONNECT_OUTCOME_RE } from "@/lib/razorpay-connect";
import { isRazorpayOauthConfigured } from "@/lib/razorpay-oauth";
import { requireVendorRole } from "@/lib/rbac";
import { isSecretBoxConfigured } from "@/lib/secret-box";
import { isCashfreeConfigured } from "@/lib/cashfree-oauth";
import { ONLINE_CRED_SELECT, onlineGateway } from "@/lib/online-payment";

import { OnboardingForm } from "./OnboardingForm";

export const dynamic = "force-dynamic";

/**
 * Server half of setup: what only the server knows about online payment (Razorpay, Cashfree), for step 2.
 * The layout has already let only an unfinished store's OWNER through. The
 * encrypted credentials are read for presence only and never reach the form.
 */
export default async function OnboardingPage(props: {
  searchParams: Promise<{ razorpay?: string | string[]; cashfree?: string | string[] }>;
}) {
  const { vendor } = await requireVendorRole("OWNER");
  const params = await props.searchParams;
  const outcomeOf = (raw: string | string[] | undefined) =>
    typeof raw === "string" && CONNECT_OUTCOME_RE.test(raw) ? raw : null;
  const rzpOutcome = outcomeOf(params.razorpay);
  const cfOutcome = rzpOutcome ? null : outcomeOf(params.cashfree);

  const settings = await prisma.vendorSettings.findUnique({
    where: { vendorId: vendor.id },
    select: ONLINE_CRED_SELECT,
  });

  const gateway = onlineGateway(vendor, settings);
  const onlineAllowed = isSecretBoxConfigured() && PLAN_LIMITS[vendor.plan].razorpayLinks;

  return (
    <OnboardingForm
      razorpay={{
        connected: gateway !== null,
        gateway,
        canConnect: isRazorpayOauthConfigured() && onlineAllowed,
        canConnectCashfree: isCashfreeConfigured() && onlineAllowed,
        outcome: rzpOutcome ?? cfOutcome,
        outcomeGateway: cfOutcome ? "cashfree" : "razorpay",
      }}
    />
  );
}
