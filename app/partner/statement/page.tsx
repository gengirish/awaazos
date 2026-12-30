import Link from "next/link";
import { notFound } from "next/navigation";

import { BusinessDetails } from "@/components/legal/BusinessDetails";
import { PrintButton } from "@/components/receipts/PrintButton";
import {
  AFFILIATE_HOLD_DAYS,
  PARTNER_STORE_STATUS_LABEL,
  PAYOUT_METHOD_LABEL,
  affiliateTermsText,
} from "@/lib/affiliate";
import { loadPartnerDashboard } from "@/lib/affiliate-server";
import { BRAND_NAME } from "@/lib/brand";
import { siteOrigin } from "@/lib/canonical-host";
import { formatINR } from "@/lib/currency";
import { formatIstDate, formatIstDateTime } from "@/lib/datetime";
import { PARTNER_ENDED_BY_PARTNER_TEXT } from "@/lib/partner-ending";
import { PARTNER_TERMS_PATH, hasAcceptedCurrentTerms } from "@/lib/partner-terms";
import { AuthError, requirePlatformRole } from "@/lib/rbac";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: `Partner statement — ${BRAND_NAME}`, robots: { index: false, follow: false } };

/**
 * /partner/statement — the partner's statement to print or save as PDF
 * (lib/partner-terms.ts rule 3): who they are, the terms they accepted, totals, the
 * stores they brought and every payout. The same reads as /partner
 * (loadPartnerDashboard), so it shows nothing the page doesn't: no store's
 * contacts, orders, plan or amounts. No partner → 404. No loading.tsx.
 */
export default async function PartnerStatementPage() {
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
  const { balance, termsAccepted } = partner;

  return (
    <main id="main" className="mx-auto max-w-3xl bg-white px-4 py-6 text-foreground print:max-w-none print:p-0">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link href="/partner" className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline">
          Back to your partner page
        </Link>
        <PrintButton className="min-h-11">Print or save as PDF</PrintButton>
      </div>

      <header className="border-b pb-4">
        <p className="font-display text-lg font-bold text-primary">{BRAND_NAME}</p>
        <h1 className="mt-2 font-display text-2xl font-bold">Partner statement</h1>
        <p className="mt-1 text-sm text-muted-foreground">Made on {formatIstDateTime(now)} IST · all time</p>
      </header>

      <section aria-labelledby="who" className="mt-5 grid gap-4 sm:grid-cols-2 print:grid-cols-2">
        <div>
          <h2 id="who" className="text-sm font-semibold">
            Partner
          </h2>
          <dl className="mt-1 space-y-0.5 text-sm">
            <div>
              <dt className="inline text-muted-foreground">Name: </dt>
              <dd className="inline">{partner.name}</dd>
            </div>
            <div>
              <dt className="inline text-muted-foreground">Partner code: </dt>
              <dd className="inline font-mono">{partner.code}</dd>
            </div>
            <div>
              <dt className="inline text-muted-foreground">Share for new stores: </dt>
              <dd className="inline">{affiliateTermsText(partner.terms)}, excluding GST</dd>
            </div>
            <div>
              <dt className="inline text-muted-foreground">Partner terms: </dt>
              <dd className="inline">
                {termsAccepted
                  ? `version ${termsAccepted.version}, accepted ${formatIstDate(termsAccepted.acceptedAt)}${
                      hasAcceptedCurrentTerms(termsAccepted.version) ? "" : " (a newer version is published)"
                    }`
                  : "not accepted yet"}
              </dd>
            </div>
            {partner.ending ? (
              <div>
                <dt className="inline text-muted-foreground">Partnership: </dt>
                <dd className="inline">
                  ended {formatIstDate(partner.ending.endedAt)} ({PARTNER_ENDED_BY_PARTNER_TEXT[partner.ending.endedBy]})
                </dd>
              </div>
            ) : null}
            <div>
              <dt className="inline text-muted-foreground">Link: </dt>
              <dd className="inline">{partner.linkPaused ? "not counting new sign-ups" : "counting new sign-ups"}</dd>
            </div>
          </dl>
        </div>
        <div className="text-sm [&_a]:underline [&_p]:leading-6">
          <h2 className="text-sm font-semibold">From</h2>
          <BusinessDetails />
        </div>
      </section>

      <section aria-labelledby="totals" className="mt-6">
        <h2 id="totals" className="font-display text-lg font-semibold">
          Totals
        </h2>
        <table className="mt-2 w-full text-sm">
          <tbody className="divide-y">
            <tr>
              <th scope="row" className="py-1.5 text-left font-normal">Earned so far</th>
              <td className="py-1.5 text-right font-mono">{formatINR(balance.earnedPaise)}</td>
            </tr>
            <tr>
              <th scope="row" className="py-1.5 text-left font-normal">Of that, in the {AFFILIATE_HOLD_DAYS}-day hold</th>
              <td className="py-1.5 text-right font-mono">{formatINR(balance.heldPaise)}</td>
            </tr>
            <tr>
              <th scope="row" className="py-1.5 text-left font-normal">Paid to you (settled, before TDS)</th>
              <td className="py-1.5 text-right font-mono">{formatINR(balance.paidPaise)}</td>
            </tr>
            <tr className="font-semibold">
              <th scope="row" className="py-1.5 text-left">Payable now</th>
              <td className="py-1.5 text-right font-mono">{formatINR(balance.payablePaise)}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section aria-labelledby="st-stores" className="mt-6">
        <h2 id="st-stores" className="font-display text-lg font-semibold">
          Stores you brought ({partner.stores.length})
        </h2>
        {partner.stores.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">None yet.</p>
        ) : (
          <table className="mt-2 w-full text-left text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="py-1 pr-2 font-medium">Store</th>
                <th scope="col" className="py-1 pr-2 font-medium">Signed up</th>
                <th scope="col" className="py-1 pr-2 font-medium">First paid</th>
                <th scope="col" className="py-1 pr-2 font-medium">Your share</th>
                <th scope="col" className="py-1 font-medium">Now</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {partner.stores.map((s, i) => (
                <tr key={i} className="align-top">
                  <td className="py-1.5 pr-2">{s.name}</td>
                  <td className="py-1.5 pr-2">{formatIstDate(s.signedUpAt)}</td>
                  <td className="py-1.5 pr-2">{s.firstPaidAt ? formatIstDate(s.firstPaidAt) : "—"}</td>
                  <td className="py-1.5 pr-2">
                    {affiliateTermsText(s.terms)}
                    {s.shareEndsAt ? `, until ${formatIstDate(s.shareEndsAt)}` : ""}
                  </td>
                  <td className="py-1.5">{PARTNER_STORE_STATUS_LABEL[s.status]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section aria-labelledby="st-payouts" className="mt-6">
        <h2 id="st-payouts" className="font-display text-lg font-semibold">
          Payouts ({partner.payouts.length})
        </h2>
        {partner.payouts.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">None yet.</p>
        ) : (
          <table className="mt-2 w-full text-left text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="py-1 pr-2 font-medium">Date</th>
                <th scope="col" className="py-1 pr-2 text-right font-medium">Settled</th>
                <th scope="col" className="py-1 pr-2 text-right font-medium">TDS</th>
                <th scope="col" className="py-1 pr-2 text-right font-medium">Sent</th>
                <th scope="col" className="py-1 font-medium">Method · reference</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {partner.payouts.map((po) => (
                <tr key={`${po.reference}-${po.paidAt.toISOString()}`} className="align-top">
                  <td className="py-1.5 pr-2">{formatIstDate(po.paidAt)}</td>
                  <td className="py-1.5 pr-2 text-right font-mono">{formatINR(po.grossPaise)}</td>
                  <td className="py-1.5 pr-2 text-right font-mono">{formatINR(po.tdsPaise)}</td>
                  <td className="py-1.5 pr-2 text-right font-mono">{formatINR(po.netPaise)}</td>
                  <td className="break-all py-1.5">
                    {PAYOUT_METHOD_LABEL[po.method as keyof typeof PAYOUT_METHOD_LABEL] ?? po.method} · {po.reference}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <footer className="mt-8 border-t pt-3 text-xs text-muted-foreground">
        Earnings are a share of what each store paid {BRAND_NAME}, excluding GST, and become payable {AFFILIATE_HOLD_DAYS} days
        after each payment. Partner terms: {siteOrigin(process.env)}
        {PARTNER_TERMS_PATH}
      </footer>
    </main>
  );
}
