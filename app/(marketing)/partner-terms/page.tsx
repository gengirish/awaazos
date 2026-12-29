import type { Metadata } from "next";

import { BusinessDetails } from "@/components/legal/BusinessDetails";
import { BRAND_NAME } from "@/lib/brand";
import { PARTNER_TERMS_SECTIONS, PARTNER_TERMS_UPDATED, PARTNER_TERMS_VERSION } from "@/lib/partner-terms";

export const metadata: Metadata = {
  title: `Partner terms — ${BRAND_NAME}`,
  description: `The terms of the ${BRAND_NAME} partner programme: what partners earn, when we pay, and how it ends.`,
};

/**
 * /partner-terms — the partner terms, public (lib/partner-terms.ts). The text lives in
 * PARTNER_TERMS_SECTIONS so this page, the acceptance on /partner and the emailed copy
 * can never differ. Accepting happens on /partner, signed in.
 */
export default function PartnerTermsPage() {
  return (
    <>
      <h1>Partner terms</h1>
      <p>
        Version {PARTNER_TERMS_VERSION} · Last updated: {PARTNER_TERMS_UPDATED}
      </p>
      <p>
        These terms apply to people we invite to refer sellers to {BRAND_NAME} for a share of what those stores pay.
        Partners accept them on their partner page, and we email each partner a copy of the version they accepted.
      </p>
      {PARTNER_TERMS_SECTIONS.map((s, i) => (
        <section key={s.id} aria-labelledby={`pt-${s.id}`}>
          <h2 id={`pt-${s.id}`}>
            {i + 1}. {s.title}
          </h2>
          <ul>
            {s.points.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </section>
      ))}
      <h2>Who we are</h2>
      <BusinessDetails />
    </>
  );
}
