import type { Metadata } from "next";

import { CashfreeConnectClient } from "@/components/settings/CashfreeConnectClient";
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
import { cashfreeConfig, isCashfreeConfigured } from "@/lib/cashfree-oauth";
import { isOnlinePaymentEnabled, ONLINE_CRED_SELECT } from "@/lib/online-payment";
import { hasCashfreeConnection, hasLiveCashfreeConnection } from "@/lib/storefront-cashfree";
import {
  hasLiveOauthConnection,
  hasOauthConnection,
  hasStoredRazorpayKeys,
  appBaseUrl,
  vendorWebhookUrl,
} from "@/lib/storefront-razorpay";

import { requireSettingsContext } from "../_context";
import { BRAND_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: `Payments · Settings · ${BRAND_NAME}` };

export default async function PaymentsSettingsPage(props: {
  searchParams: Promise<{ razorpay?: string | string[]; cashfree?: string | string[] }>;
}) {
  const { vendor, isOwner, storeKind } = await requireSettingsContext();
  const params = await props.searchParams;
  const outcomeOf = (raw: string | string[] | undefined) =>
    typeof raw === "string" && CONNECT_OUTCOME_RE.test(raw) ? raw : null;
  const outcome = outcomeOf(params.razorpay);
  const cashfreeOutcome = outcomeOf(params.cashfree);

  const settings = await prisma.vendorSettings.findUnique({
    where: { vendorId: vendor.id },
    select: {
      acceptPayOnDelivery: true,
      // Presence only — the encrypted secrets and tokens never leave this server component.
      ...ONLINE_CRED_SELECT,
    },
  });

  const oauth = hasOauthConnection(settings);
  const keys = hasStoredRazorpayKeys(settings);
  const method = oauth ? "oauth" : keys ? "keys" : null;
  const cashfree = hasCashfreeConnection(settings);
  const cfMode = settings?.cashfreeMode === "production" || settings?.cashfreeMode === "sandbox" ? settings.cashfreeMode : null;
  const cfg = cashfreeConfig();
  // Only worth a KV read when there is a connection a gateway could have refused.
  const anyIssue = method || cashfree ? await getRazorpayIssue(vendor.id) : null;
  const issueGateway = anyIssue?.gateway ?? "razorpay";
  const issue = anyIssue && issueGateway === "razorpay" ? anyIssue : null;
  const cashfreeIssue = anyIssue && issueGateway === "cashfree" ? anyIssue : null;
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
        {isCashfreeConfigured() || cashfree ? (
          <SettingsCard
            title="Online payments (Cashfree)"
            description="Or let customers pay online into your own Cashfree account. A store uses one of the two."
          >
            <CashfreeConnectClient
              storeKind={storeKind}
              connected={cashfree}
              merchantId={cashfree ? settings?.cashfreeMerchantId ?? null : null}
              mode={cfMode}
              needsReconnect={cashfree && (!hasLiveCashfreeConnection(settings) || (cfg !== null && cfMode !== cfg.mode))}
              available={isCashfreeConfigured()}
              razorpayConnected={method !== null}
              outcome={cashfreeOutcome}
              issue={cashfreeIssue ? { kind: cashfreeIssue.kind, at: formatIstDateTime(cashfreeIssue.at) } : null}
              planEligible={PLAN_LIMITS[vendor.plan].razorpayLinks}
              encryptionConfigured={isSecretBoxConfigured()}
              isOwner={isOwner}
            />
          </SettingsCard>
        ) : null}
      </div>
    </>
  );
}
