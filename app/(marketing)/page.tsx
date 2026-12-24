import type { Metadata } from "next";

import { CtaBanner } from "@/components/marketing/CtaBanner";
import { Faq } from "@/components/marketing/Faq";
import { Features } from "@/components/marketing/Features";
import { Hero } from "@/components/marketing/Hero";
import { HowItWorks } from "@/components/marketing/HowItWorks";
import { OnlinePayments } from "@/components/marketing/OnlinePayments";
import { PainReels } from "@/components/marketing/PainReels";
import { PricingTeaser } from "@/components/marketing/PricingTeaser";
import { ProofStories } from "@/components/marketing/ProofStories";
import { siteUrl } from "@/lib/canonical-host";
import { organizationJsonLdScript } from "@/lib/organization-jsonld";

// Title and description come from the root layout; this only adds the self-canonical
// and the CiteForge site-verification tag (homepage only, which is where CiteForge looks).
export const metadata: Metadata = {
  alternates: { canonical: siteUrl("/") },
  verification: {
    other: { "citeforge-site-verification": "s4hKnwmwbshyZq_Yqg7x4LKEi83Cp-Hl" },
  },
};

export default function MarketingHomePage() {
  return (
    <>
      {/* Constant data from lib/business-contact.ts, `<` escaped: nothing user-written. */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: organizationJsonLdScript() }} />
      <Hero />
      <HowItWorks />
      <PainReels />
      <OnlinePayments />
      <Features />
      <ProofStories />
      <PricingTeaser />
      <Faq />
      <CtaBanner />
    </>
  );
}
