import { notFound } from "next/navigation";

import {
  AffiliateArchiveButton,
  AffiliateStopToggle,
  CopyAffiliateLink,
  DeleteAffiliatePayout,
} from "@/components/admin/AffiliateActions";
import { AffiliateEndForm, AffiliateFinalStatementResend } from "@/components/admin/AffiliateEndControls";
import { AffiliateForm } from "@/components/admin/AffiliateForm";
import { AffiliateLoginControls } from "@/components/admin/AffiliateLoginControls";
import { AffiliatePayoutDetailsReveal } from "@/components/admin/AffiliatePayoutDetailsReveal";
import { AffiliatePayoutForm } from "@/components/admin/AffiliatePayoutForm";
import { PartnerSummary } from "@/components/admin/affiliate-field";
import {
  PAY_TO_METHOD_LABEL,
  indianFinancialYear,
  paidThisFinancialYear,
  payToLine,
  payoutMethodFor,
  recentlyChanged,
} from "@/lib/partner-payout-details";
import { EmptyState } from "@/components/ui/empty-state";
import {
  AFFILIATE_HOLD_DAYS,
  AFFILIATE_PAYOUT_MIN_PAISE,
  PAYOUT_METHOD_LABEL,
  affiliateLinkPath,
  affiliateTermsText,
  partnerHasMoneyDue,
  partnerOnMainList,
} from "@/lib/affiliate";
import { loadAffiliateReport, type PartnerReport } from "@/lib/affiliate-server";
import { BRAND_NAME } from "@/lib/brand";
import { siteOrigin } from "@/lib/canonical-host";
import { TRIAL_DAYS } from "@/lib/constants";
import { formatINR } from "@/lib/currency";
import { formatIstDate } from "@/lib/datetime";
import { AuthError, requirePlatformRole } from "@/lib/rbac";
import { PARTNER_ENDED_BY_ADMIN_RECORD } from "@/lib/partner-ending";
import { hasAcceptedCurrentTerms } from "@/lib/partner-terms";

export const dynamic = "force-dynamic";
export const metadata = { title: `Partners — ${BRAND_NAME}` };

/**
 * /admin/affiliates — partners who bring sellers for a cash share
 * (lib/affiliate.ts). SUPER_ADMIN only: it sets what we pay. Earnings are
 * derived from subscription charges on each render; payouts are recorded here
 * after the money has been sent from our own account.
 */
export default async function AdminAffiliatesPage() {
  try {
    const { user } = await requirePlatformRole("SUPER_ADMIN");
    if (user.role !== "SUPER_ADMIN") notFound();
  } catch (err) {
    if (err instanceof AuthError) notFound();
    throw err;
  }

  const now = new Date();
  const partners = await loadAffiliateReport(now);
  // Rule 9: an archived partner owed money again stays on the main list.
  const listed = partners.filter(partnerOnMainList);
  const archived = partners.filter((p) => !partnerOnMainList(p));
  const origin = siteOrigin(process.env);
  const [dd, mm, yyyy] = formatIstDate(now).split("/");
  const todayIst = `${yyyy}-${mm}-${dd}`;

  return (
    <>
      <header className="mx-auto mb-6 max-w-3xl">
        <h1 className="font-display text-3xl font-bold text-foreground">Partners</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          People who bring sellers through their own link, for a share of what those stores pay, excluding GST. A
          seller who signs up through a partner&apos;s link gets the usual {TRIAL_DAYS}-day trial. Earnings become payable{" "}
          {AFFILIATE_HOLD_DAYS} days after each payment; pay balances of {formatINR(AFFILIATE_PAYOUT_MIN_PAISE)} or
          more, then record the payout here.
        </p>
      </header>

      <main id="main" className="mx-auto max-w-3xl space-y-8">
        <section aria-labelledby="new-partner" className="rounded-lg border bg-card p-4 shadow-xs sm:p-5">
          <h2 id="new-partner" className="font-display text-lg font-semibold">
            New partner
          </h2>
          <div className="mt-4">
            <AffiliateForm />
          </div>
        </section>

        <section aria-labelledby="partner-list">
          <h2 id="partner-list" className="sr-only">
            Partners
          </h2>
          {listed.length === 0 ? (
            archived.length === 0 ? (
              <EmptyState title="No partners yet" description="Add one above to get their link." />
            ) : (
              <EmptyState
                title="No active partners"
                description="Add one above, or restore one from Archived partners below."
              />
            )
          ) : (
            <ul className="space-y-4">
              {listed.map((p) => (
                <li key={p.id}>
                  <PartnerCard partner={p} origin={origin} todayIst={todayIst} />
                </li>
              ))}
            </ul>
          )}
        </section>

        {archived.length > 0 ? (
          <section aria-labelledby="archived-partners">
            <details>
              <PartnerSummary>
                <span id="archived-partners">Archived partners ({archived.length})</span>
              </PartnerSummary>
              <ul className="mt-3 space-y-4">
                {archived.map((p) => (
                  <li key={p.id}>
                    <PartnerCard partner={p} origin={origin} todayIst={todayIst} />
                  </li>
                ))}
              </ul>
            </details>
          </section>
        ) : null}
      </main>
    </>
  );
}

function PartnerCard({ partner: p, origin, todayIst }: { partner: PartnerReport; origin: string; todayIst: string }) {
  const now = new Date();
  const details = p.payoutDetails;
  const changedRecently = recentlyChanged(details?.accountChangedAt ?? null, now);
  const url = `${origin}${affiliateLinkPath(p.code)}`;
  const headingId = `partner-${p.id}`;
  const moneyDue = partnerHasMoneyDue(p.balance);
  return (
    <article aria-labelledby={headingId} className="rounded-lg border bg-card p-4 shadow-xs sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={headingId} className="truncate font-semibold text-foreground">
            {p.name}
            {p.ending ? (
              <span className="ml-2 rounded-full border px-2 py-0.5 text-xs font-medium text-muted-foreground">
                Ended {formatIstDate(p.ending.endedAt)}
                {p.archivedAt ? " · archived" : ""}
                {moneyDue ? " · money due" : ""}
              </span>
            ) : null}
            {p.ending ? null : p.archivedAt ? (
              <span className="ml-2 rounded-full border px-2 py-0.5 text-xs font-medium text-muted-foreground">
                Archived {formatIstDate(p.archivedAt)}
                {moneyDue ? " · money due" : ""}
              </span>
            ) : p.stoppedAt ? (
              <span className="ml-2 rounded-full border px-2 py-0.5 text-xs font-medium text-muted-foreground">
                Stopped {formatIstDate(p.stoppedAt)}
              </span>
            ) : null}
          </h3>
          <p className="text-sm text-muted-foreground">
            {affiliateTermsText(p.terms)} · {p.stores.length} signed up · {p.payingStores} paying
          </p>
          {p.email || p.phone ? (
            <p className="truncate text-sm text-muted-foreground">{[p.email, p.phone].filter(Boolean).join(" · ")}</p>
          ) : null}
          {p.note ? <p className="text-sm text-muted-foreground">{p.note}</p> : null}
        </div>
        <p className="sm:text-right">
          <span className="block text-xs text-muted-foreground">Payable now</span>
          <span className="font-mono text-lg font-bold text-foreground">{formatINR(p.balance.payablePaise)}</span>
        </p>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="break-all font-mono text-sm text-foreground">{url}</span>
        <CopyAffiliateLink url={url} />
      </div>

      <dl className="mt-4 grid grid-cols-3 gap-2 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">Earned</dt>
          <dd className="font-mono text-foreground">{formatINR(p.balance.earnedPaise)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">In the {AFFILIATE_HOLD_DAYS}-day hold</dt>
          <dd className="font-mono text-foreground">{formatINR(p.balance.heldPaise)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Paid out</dt>
          <dd className="font-mono text-foreground">{formatINR(p.balance.paidPaise)}</dd>
        </div>
      </dl>

      {p.stores.length > 0 ? (
        <table className="mt-4 w-full text-sm">
          <caption className="sr-only">Stores {p.name} brought</caption>
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th scope="col" className="py-2 font-medium">
                Store
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                Earned
              </th>
            </tr>
          </thead>
          <tbody>
            {p.stores.map((s) => (
              <tr key={s.vendorId} className="border-b align-top last:border-0">
                <th scope="row" className="py-2 pr-2 text-left font-normal">
                  <span className="block font-medium text-foreground">{s.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    Signed up {formatIstDate(s.signedUpAt)}
                    {s.earnings
                      ? ` · first paid ${formatIstDate(s.earnings.firstChargeAt)}${
                          s.earnings.shareEndsAt ? `, share until ${formatIstDate(s.earnings.shareEndsAt)}` : ""
                        }`
                      : " · not paid yet"}
                  </span>
                  <span className="block text-xs text-muted-foreground">{affiliateTermsText(s.terms)}</span>
                </th>
                <td className="py-2 text-right font-mono text-foreground">{formatINR(s.earnedPaise)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="mt-4 text-sm text-muted-foreground">No sign-ups through this link yet.</p>
      )}

      {p.payouts.length > 0 ? (
        <section aria-label={`Payouts to ${p.name}`} className="mt-4">
          <h4 className="text-xs font-medium text-muted-foreground">Payouts</h4>
          <ul className="mt-1 divide-y">
            {p.payouts.map((po) => (
              <li key={po.id} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-2 text-sm">
                <div className="min-w-0">
                  <p className="text-foreground">
                    {formatIstDate(po.paidAt)} ·{" "}
                    <span className="font-mono">{formatINR(po.netPaise)}</span> sent
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Settled <span className="font-mono">{formatINR(po.grossPaise)}</span>, TDS{" "}
                    <span className="font-mono">{formatINR(po.tdsPaise)}</span>
                  </p>
                  <p className="break-all text-xs text-muted-foreground">
                    {PAYOUT_METHOD_LABEL[po.method as keyof typeof PAYOUT_METHOD_LABEL] ?? po.method} · {po.reference}
                    {po.note ? ` · ${po.note}` : ""}
                  </p>
                </div>
                <DeleteAffiliatePayout
                  partnerId={p.id}
                  payoutId={po.id}
                  label={`of ${formatINR(po.grossPaise)} on ${formatIstDate(po.paidAt)}`}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <p className="mt-3 text-xs text-muted-foreground">
        Partner terms:{" "}
        {p.termsAccepted
          ? `version ${p.termsAccepted.version} accepted ${formatIstDate(p.termsAccepted.acceptedAt)}${
              hasAcceptedCurrentTerms(p.termsAccepted.version) ? "" : " (not the current version)"
            } · copy ${p.termsAccepted.emailedAt ? "emailed" : "not emailed yet"}`
          : "not accepted"}
      </p>
      <section aria-label={`Payout details of ${p.name}`} className="mt-3 text-sm" data-testid="payout-details-masked">
        <h4 className="text-xs font-medium text-muted-foreground">Payout details (entered by the partner)</h4>
        {details?.payTo || details?.tax ? (
          <>
            <p className="mt-1 text-foreground">
              {details.payTo ? (
                <>
                  {PAY_TO_METHOD_LABEL[details.payTo.method]} <span className="font-mono">{details.payTo.masked}</span>
                  {details.payTo.method === "bank" ? ` · ${details.payTo.ifsc} · ${details.payTo.holderName}` : ""}
                </>
              ) : (
                "No account to pay to"
              )}
              {" · "}
              {details.tax ? (
                <>
                  PAN <span className="font-mono">{details.tax.panMasked}</span>
                  {details.tax.gstin ? ` · GSTIN ${details.tax.gstin}` : ""}
                </>
              ) : (
                "no PAN"
              )}
            </p>
            {changedRecently && details.accountChangedAt ? (
              <p className="mt-1 font-medium text-warning">
                Account changed {formatIstDate(details.accountChangedAt)}: confirm with the partner before paying.
              </p>
            ) : null}
            <AffiliatePayoutDetailsReveal partnerId={p.id} name={p.name} />
          </>
        ) : (
          <p className="mt-1 text-muted-foreground">
            {details?.accountRemovedAt
              ? `Account removed on archive (${formatIstDate(details.accountRemovedAt)}).`
              : "None yet. The partner adds them on their partner page."}
          </p>
        )}
      </section>
      {p.ending ? (
        <div className="mt-2 space-y-2 rounded-md border bg-muted/40 p-3 text-sm">
          <p className="text-foreground">
            Partnership ended {formatIstDate(p.ending.endedAt)}: {PARTNER_ENDED_BY_ADMIN_RECORD[p.ending.endedBy]}{" "}
            · final statement {p.ending.emailedAt ? `emailed ${formatIstDate(p.ending.emailedAt)}` : "not emailed yet"}
          </p>
          {p.ending.reason ? <p className="text-muted-foreground">Reason given: {p.ending.reason}</p> : null}
          <AffiliateFinalStatementResend partnerId={p.id} />
        </div>
      ) : null}
      <div className="mt-4 space-y-2 border-t pt-3">
        <details>
          <PartnerSummary>Record a payout</PartnerSummary>
          <div className="pt-2">
            <AffiliatePayoutForm
              partnerId={p.id}
              payablePaise={p.balance.payablePaise}
              todayIst={todayIst}
              onFile={{
                payTo: details?.payTo ? payToLine(details.payTo) : null,
                method: payoutMethodFor(details?.payTo ?? null),
                panOnFile: details?.tax != null,
                changedOn: changedRecently && details?.accountChangedAt ? formatIstDate(details.accountChangedAt) : null,
                paidThisFyPaise: paidThisFinancialYear(p.payouts, now),
                fyLabel: indianFinancialYear(now).label,
              }}
            />
          </div>
        </details>
        <details>
          <PartnerSummary>Partner page login{p.login ? "" : " (none)"}</PartnerSummary>
          <div className="pt-2">
            <AffiliateLoginControls
              partnerId={p.id}
              name={p.name}
              loginEmail={p.login?.email ?? null}
              linkExpiresAt={p.loginLinkExpiresAt?.toISOString() ?? null}
              partnerEmail={p.email}
              ended={p.ending !== null}
            />
          </div>
        </details>
        <details>
          <PartnerSummary>Edit details and terms</PartnerSummary>
          <div className="pt-2">
            <AffiliateForm
              partnerId={p.id}
              initial={{
                name: p.name,
                email: p.email,
                phone: p.phone,
                note: p.note,
                shareBps: p.terms.shareBps,
                shareMonths: p.terms.shareMonths,
              }}
            />
          </div>
        </details>
        {p.ending ? null : (
          <details>
            <PartnerSummary>End the partnership</PartnerSummary>
            <div className="pt-2">
              <AffiliateEndForm partnerId={p.id} code={p.code} name={p.name} />
            </div>
          </details>
        )}
        <div className="flex flex-wrap items-start gap-2">
          {/* Archived or ended means no sign-ups anyway, so the stop toggle only shows on live partners. */}
          {p.archivedAt || p.ending ? null : <AffiliateStopToggle partnerId={p.id} stopped={p.stoppedAt !== null} />}
          <AffiliateArchiveButton partnerId={p.id} name={p.name} archived={p.archivedAt !== null} moneyDue={moneyDue} />
        </div>
      </div>
    </article>
  );
}
