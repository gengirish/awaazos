import { Download, FileText } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { VendorSignOutButton } from "@/components/auth/VendorSignOutButton";
import { BrandLogo } from "@/components/brand/BrandLogo";
import { PartnerSummary } from "@/components/admin/affiliate-field";
import { PartnerCopyButton } from "@/components/partner/PartnerCopyButton";
import { PartnerPayoutDetailsForm } from "@/components/partner/PartnerPayoutDetailsForm";
import { PartnerTermsAccept, PartnerTermsEmailButton } from "@/components/partner/PartnerTermsControls";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import {
  AFFILIATE_COOKIE_DAYS,
  AFFILIATE_HOLD_DAYS,
  AFFILIATE_PAYOUT_MIN_PAISE,
  PARTNER_STORE_STATUS_LABEL,
  PAYOUT_METHOD_LABEL,
  affiliateLinkPath,
  affiliateLinkTo,
  affiliateTermsText,
  type PartnerStoreStatus,
} from "@/lib/affiliate";
import { loadPartnerDashboard } from "@/lib/affiliate-server";
import { BRAND_NAME } from "@/lib/brand";
import { SUPPORT_EMAIL } from "@/lib/business-contact";
import { siteOrigin } from "@/lib/canonical-host";
import { TRIAL_DAYS } from "@/lib/constants";
import { formatINR } from "@/lib/currency";
import { formatIstDate } from "@/lib/datetime";
import { env } from "@/lib/env";
import {
  PARTNER_STATEMENT_PATH,
  PARTNER_TERMS_PATH,
  PARTNER_TERMS_VERSION,
  hasAcceptedCurrentTerms,
  partnerTermsAccepting,
} from "@/lib/partner-terms";
import { PARTNER_ENDED_BY_PARTNER_TEXT } from "@/lib/partner-ending";
import { isPartnerDetailsConfigured } from "@/lib/partner-payout-details-server";
import { PAIN_REEL_STORES, painReelLinks, painReelPath, type PainReelStore } from "@/lib/pain-reels";
import { qrPngDataUrl, qrSvgDataUrl } from "@/lib/qr";
import { AuthError, requirePlatformRole } from "@/lib/rbac";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: `Partner — ${BRAND_NAME}`, robots: { index: false, follow: false } };

const STATUS_CLASS: Record<PartnerStoreStatus, string> = {
  paying: "border-success text-success",
  trial: "border-input text-foreground",
  not_paying: "border-input text-muted-foreground",
};

/** The film rows, named for the seller a partner would send them to. */
const REEL_ROW_LABEL: Record<PainReelStore, string> = {
  kitchen: "For home kitchens and bakers",
  jewellery: "For jewellery and other products",
  clothing: "For clothing sellers",
};

/**
 * /partner — a partner's own page (lib/affiliate.ts rule 10): their links, the
 * stores they brought (name and billing state only), what they've earned and
 * what we've paid them. Read on render only; nothing here writes. An account
 * that isn't linked to a partner gets a 404. No loading.tsx here: it would turn
 * that 404 into a 200.
 */
export default async function PartnerPage() {
  let userId: string;
  try {
    ({
      user: { id: userId },
    } = await requirePlatformRole("USER"));
  } catch (err) {
    if (err instanceof AuthError) notFound();
    throw err;
  }

  const now = new Date();
  const partner = await loadPartnerDashboard(userId, now);
  if (!partner) notFound();

  const origin = siteOrigin(process.env);
  const link = `${origin}${affiliateLinkPath(partner.code)}`;
  const [qrSvg, qrPng] = await Promise.all([qrSvgDataUrl(link, 160), qrPngDataUrl(link, 600)]);
  const reels = painReelLinks(env.PAIN_REEL_BASE_URL, origin).map((r) => ({
    ...r,
    url: `${origin}${affiliateLinkTo(partner.code, painReelPath(r.id))}`,
  }));
  const { balance, termsAccepted } = partner;
  const acceptedCurrent = hasAcceptedCurrentTerms(termsAccepted?.version);
  const canAccept = partnerTermsAccepting(env.PARTNER_TERMS_ACCEPTING);

  return (
    <div className="min-h-dvh bg-muted/40">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-card focus:px-3 focus:py-2 focus:shadow"
      >
        Skip to main content
      </a>
      <header className="border-b bg-card">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-2">
          <BrandLogo size="sm" />
          <VendorSignOutButton variant="header" />
        </div>
      </header>

      <main id="main" className="mx-auto max-w-3xl space-y-6 px-4 py-6 pb-12">
        <div>
          <h1 className="font-display text-3xl font-bold text-foreground">Partner page</h1>
          <p className="mt-1 text-muted-foreground">{partner.name}</p>
        </div>

        {partner.ending ? (
          <Notice tone="warning">
            Your partnership ended on {formatIstDate(partner.ending.endedAt)} (
            {PARTNER_ENDED_BY_PARTNER_TEXT[partner.ending.endedBy]}). Your link no longer counts new sign-ups. Stores you
            already brought keep earning, and we pay what you&apos;ve earned. We emailed you a final statement; questions
            to{" "}
            <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium underline">
              {SUPPORT_EMAIL}
            </a>
            .
          </Notice>
        ) : partner.linkPaused ? (
          <Notice tone="warning">
            Your link isn&apos;t counting new sign-ups right now. Stores you already brought keep earning. To start it
            again, write to us at{" "}
            <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium underline">
              {SUPPORT_EMAIL}
            </a>
            .
          </Notice>
        ) : null}

        <section aria-labelledby="terms" className="rounded-lg border bg-card p-4 shadow-xs sm:p-5">
          <h2 id="terms" className="font-display text-lg font-semibold">
            Your partner terms
          </h2>
          {acceptedCurrent && termsAccepted ? (
            <>
              <p className="mt-1 text-sm text-muted-foreground">
                You accepted the{" "}
                <Link href={PARTNER_TERMS_PATH} className="font-medium text-primary underline">
                  partner terms
                </Link>{" "}
                (version {termsAccepted.version}) on {formatIstDate(termsAccepted.acceptedAt)}.{" "}
                {termsAccepted.emailedAt
                  ? "We emailed you a copy. Keep it: it is your record of the arrangement."
                  : "We couldn't email your copy yet. Ask for one below."}
              </p>
              <div className="mt-3">
                <PartnerTermsEmailButton />
              </div>
            </>
          ) : (
            <>
              <p className="mt-1 text-sm text-muted-foreground">
                {termsAccepted
                  ? `The partner terms have changed since you accepted version ${termsAccepted.version}. Until you accept the new version, the one you accepted stays in force.`
                  : "The partner terms set out what you earn, when we pay, and what happens if the arrangement ends."}{" "}
                <Link href={PARTNER_TERMS_PATH} className="font-medium text-primary underline">
                  Read the partner terms
                </Link>
                .
              </p>
              {partner.ending ? (
                <p className="mt-2 text-sm text-muted-foreground">
                  Your partnership has ended, so there are no new terms to accept.
                </p>
              ) : canAccept ? (
                <PartnerTermsAccept version={PARTNER_TERMS_VERSION} />
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">
                  We&apos;re finalising them. You&apos;ll be able to accept them here, and we&apos;ll email you a copy.
                </p>
              )}
            </>
          )}
          <div className="mt-4 border-t pt-3">
            <Link
              href={PARTNER_STATEMENT_PATH}
              className="inline-flex min-h-11 items-center gap-2 rounded-md border border-input bg-background px-3 text-sm font-medium hover:bg-accent hover:text-accent-foreground"
            >
              <FileText className="h-4 w-4" aria-hidden="true" />
              Statement to print or save
            </Link>
          </div>
        </section>

        <section aria-labelledby="money" className="rounded-lg border bg-card p-4 shadow-xs sm:p-5">
          <h2 id="money" className="font-display text-lg font-semibold">
            Your earnings
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Earnings become payable {AFFILIATE_HOLD_DAYS} days after each payment, in case it is refunded. We pay
            balances of {formatINR(AFFILIATE_PAYOUT_MIN_PAISE)} or more by UPI or bank transfer; smaller ones carry
            over.
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-xs text-muted-foreground">Payable now</dt>
              <dd className="font-mono text-lg font-bold text-foreground">{formatINR(balance.payablePaise)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">In the {AFFILIATE_HOLD_DAYS}-day hold</dt>
              <dd className="font-mono text-lg text-foreground">{formatINR(balance.heldPaise)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Earned so far</dt>
              <dd className="font-mono text-lg text-foreground">{formatINR(balance.earnedPaise)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Paid to you</dt>
              <dd className="font-mono text-lg text-foreground">{formatINR(balance.paidPaise)}</dd>
            </div>
          </dl>
        </section>

        <section aria-labelledby="your-link" className="rounded-lg border bg-card p-4 shadow-xs sm:p-5">
          <h2 id="your-link" className="font-display text-lg font-semibold">
            Your link
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            A seller who opens it and signs up within {AFFILIATE_COOKIE_DAYS} days is yours, and gets a{" "}
            {TRIAL_DAYS}-day free trial with no card needed. You earn {affiliateTermsText(partner.terms)}{" "}
            of what each store pays us, excluding GST, from its first payment.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="break-all font-mono text-sm text-foreground">{link}</span>
            <PartnerCopyButton text={link} label="your link" />
          </div>
          <div className="mt-4 flex flex-wrap items-end gap-4">
            {/* eslint-disable-next-line @next/next/no-img-element -- a data URL made on the server */}
            <img src={qrSvg} alt="QR code for your link" width={160} height={160} className="rounded-md border bg-white" />
            <a
              href={qrPng}
              download={`${BRAND_NAME}-partner-${partner.code}.png`}
              className="inline-flex min-h-11 items-center gap-2 rounded-md border border-input bg-background px-3 text-sm font-medium hover:bg-accent hover:text-accent-foreground"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Save QR code
            </a>
          </div>
        </section>

        <section aria-labelledby="stores" className="rounded-lg border bg-card p-4 shadow-xs sm:p-5">
          <h2 id="stores" className="font-display text-lg font-semibold">
            Stores you brought
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {partner.stores.length} signed up · {partner.payingStores} have paid
          </p>
          {partner.stores.length === 0 ? (
            <div className="mt-3">
              <EmptyState
                title="No sign-ups yet"
                description="Share your link with sellers. Stores that sign up through it show here."
              />
            </div>
          ) : (
            <ul className="mt-3 divide-y">
              {partner.stores.map((s, i) => (
                <li key={i} className="flex flex-wrap items-start justify-between gap-2 py-3">
                  <div className="min-w-0">
                    <p className="font-medium text-foreground">{s.name}</p>
                    <p className="text-xs text-muted-foreground">
                      Signed up {formatIstDate(s.signedUpAt)}
                      {s.firstPaidAt
                        ? ` · first paid ${formatIstDate(s.firstPaidAt)}${
                            s.shareEndsAt ? ` · your share until ${formatIstDate(s.shareEndsAt)}` : ""
                          }`
                        : ""}
                    </p>
                    <p className="text-xs text-muted-foreground">{affiliateTermsText(s.terms)}</p>
                  </div>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[s.status]}`}
                  >
                    {PARTNER_STORE_STATUS_LABEL[s.status]}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="payout-details" className="rounded-lg border bg-card p-4 shadow-xs sm:p-5">
          <h2 id="payout-details" className="font-display text-lg font-semibold">
            Payout details
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Where we send your money. We keep these encrypted, show them only masked, and email you whenever they
            change.
          </p>
          <PartnerPayoutDetailsForm
            configured={isPartnerDetailsConfigured()}
            initial={{
              payTo: partner.payoutDetails?.payTo ?? null,
              accountRemoved: partner.payoutDetails?.accountRemovedAt != null,
              tax: partner.payoutDetails?.tax ?? null,
            }}
          />
        </section>

        <section aria-labelledby="payouts" className="rounded-lg border bg-card p-4 shadow-xs sm:p-5">
          <h2 id="payouts" className="font-display text-lg font-semibold">
            Payouts
          </h2>
          {partner.payouts.length === 0 ? (
            <p className="mt-1 text-sm text-muted-foreground">No payouts yet.</p>
          ) : (
            <ul className="mt-3 divide-y">
              {partner.payouts.map((po) => (
                <li key={`${po.reference}-${po.paidAt.toISOString()}`} className="py-2 text-sm">
                  <p className="text-foreground">
                    {formatIstDate(po.paidAt)} · <span className="font-mono">{formatINR(po.netPaise)}</span> sent
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Settled <span className="font-mono">{formatINR(po.grossPaise)}</span>
                    {po.tdsPaise > 0 ? (
                      <>
                        , TDS <span className="font-mono">{formatINR(po.tdsPaise)}</span>
                      </>
                    ) : null}{" "}
                    · {PAYOUT_METHOD_LABEL[po.method as keyof typeof PAYOUT_METHOD_LABEL] ?? po.method} ·{" "}
                    <span className="break-all">{po.reference}</span>
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        {reels.length > 0 ? (
          <section aria-labelledby="films" className="rounded-lg border bg-card p-4 shadow-xs sm:p-5">
            <h2 id="films" className="font-display text-lg font-semibold">
              Films to share
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Short films about problems sellers have. Each link opens the film and counts as your link.
            </p>
            {PAIN_REEL_STORES.map((row) => {
              const inRow = reels.filter((r) => r.store === row);
              if (inRow.length === 0) return null;
              return (
                <details key={row} className="mt-2 border-t pt-1">
                  <PartnerSummary>
                    {REEL_ROW_LABEL[row]} ({inRow.length})
                  </PartnerSummary>
                  <ul className="divide-y">
                    {inRow.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-foreground">{r.title}</p>
                          <p className="break-all font-mono text-xs text-muted-foreground">{r.url}</p>
                        </div>
                        <PartnerCopyButton text={r.url} label={`link to the film ${r.title}`} />
                      </li>
                    ))}
                  </ul>
                </details>
              );
            })}
          </section>
        ) : null}

        <p className="text-sm text-muted-foreground">
          Questions about a store or a payout? Write to{" "}
          <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium text-primary underline">
            {SUPPORT_EMAIL}
          </a>
          .
        </p>
      </main>
    </div>
  );
}
