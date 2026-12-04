import type { Metadata } from "next";

import { PaymentMethodsClient } from "@/components/settings/PaymentMethodsClient";
import { RazorpayKeysClient } from "@/components/settings/RazorpayKeysClient";
import { SettingsCard, SettingsPageHeader } from "@/components/settings/SettingsChrome";
import { PLAN_LIMITS } from "@/lib/constants";
import { formatIstDateTime } from "@/lib/datetime";
import { prisma } from "@/lib/prisma";
import { storeWebsiteHost } from "@/lib/canonical-host";
import { CONNECT_OUTCOME_RE } from "@/lib/razorpay-connect";
import { getRazorpayIssue } from "@/lib/razorpay-issue";
import { isRazorpayOauthConfigured, publicTokenMode } from "@/lib/razorpay-oauth";
import { isSecretBoxConfigured } from "@/lib/secret-box";
import {
  hasLiveOauthConnection,
  hasOauthConnection,
  hasStoredRazorpayKeys,
  isOnlinePaymentEnabled,
  appBaseUrl,
  RAZORPAY_CRED_SELECT,
  vendorWebhookUrl,
} from "@/lib/storefront-razorpay";

import { requireSettingsContext } from "../_context";
import { BRAND_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: `Payments · Settings · ${BRAND_NAME}` };

export default async function PaymentsSettingsPage(props: { searchParams: Promise<{ razorpay?: string | string[] }> }) {
  const { vendor, isOwner, storeKind } = await requireSettingsContext();
  const rawOutcome = (await props.searchParams).razorpay;
  const outcome = typeof rawOutcome === "string" && CONNECT_OUTCOME_RE.test(rawOutcome) ? rawOutcome : null;

  const settings = await prisma.vendorSettings.findUnique({
    where: { vendorId: vendor.id },
    select: {
      acceptPayOnDelivery: true,
      // Presence only — the encrypted secrets and tokens never leave this server component.
      ...RAZORPAY_CRED_SELECT,
    },
  });

  const oauth = hasOauthConnection(settings);
  const keys = hasStoredRazorpayKeys(settings);
  const method = oauth ? "oauth" : keys ? "keys" : null;
  // Only worth a KV read when there is a connection Razorpay could have refused.
  const issue = method ? await getRazorpayIssue(vendor.id) : null;
  const razorpayKeyIdLast4 = method === "keys" && settings?.razorpayKeyId ? settings.razorpayKeyId.slice(-4) : null;

  return (
    <>
      <SettingsPageHeader title="Payments" description="How customers pay you for online orders and pre-orders." />
      <div className="space-y-4">
        <PaymentMethodsClient
          initialUpiId={vendor.upiId}
          initialUpiName={vendor.upiName}
          initialUpiQrUrl={vendor.upiQrUrl}
          storeName={vendor.name}
          initialAcceptPayOnDelivery={settings?.acceptPayOnDelivery ?? true}
          isOwner={isOwner}
          storeKind={storeKind}
          onlinePayment={isOnlinePaymentEnabled(vendor, settings)}
        />
        <SettingsCard
          title="Online payments (Razorpay)"
          description="Let customers pay online for pre-orders, into your own Razorpay account."
        >
          <RazorpayKeysClient
            storeKind={storeKind}
            initialMethod={method}
            initialKeyIdLast4={razorpayKeyIdLast4}
            accountId={oauth ? settings?.razorpayAccountId ?? null : null}
            oauthMode={oauth && settings?.razorpayPublicToken ? publicTokenMode(settings.razorpayPublicToken) : null}
            needsReconnect={oauth && !hasLiveOauthConnection(settings)}
            oauthAvailable={isRazorpayOauthConfigured()}
            outcome={outcome}
            issue={issue ? { kind: issue.kind, at: formatIstDateTime(issue.at) } : null}
            webhookUrl={isOwner ? vendorWebhookUrl(vendor.id) : ""}
            storeWebsite={storeWebsiteHost(process.env.CANONICAL_HOST, appBaseUrl())}
            planEligible={PLAN_LIMITS[vendor.plan].razorpayLinks}
            encryptionConfigured={isSecretBoxConfigured()}
            isOwner={isOwner}
            storeSlug={vendor.slug}
          />
        </SettingsCard>
      </div>
    </>
  );
}
