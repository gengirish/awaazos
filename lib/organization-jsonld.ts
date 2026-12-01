/**
 * schema.org Organization data for the landing page, so search engines tie
 * awaazdo.store to the product's Instagram, email and phone. Built from
 * lib/business-contact.ts only; pure and client-safe.
 */
import { BRAND_NAME } from "@/lib/brand";
import { PRODUCT_DOMAIN, SUPPORT_EMAIL, SUPPORT_PHONE_E164 } from "@/lib/business-contact";
import { SUPPORT_INSTAGRAM_URL } from "@/lib/support-contact";

export function organizationJsonLd() {
  const url = `https://${PRODUCT_DOMAIN}`;
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: BRAND_NAME,
    url,
    logo: `${url}/icon-512.png`,
    email: SUPPORT_EMAIL,
    sameAs: [SUPPORT_INSTAGRAM_URL],
    contactPoint: {
      "@type": "ContactPoint",
      contactType: "customer support",
      telephone: SUPPORT_PHONE_E164,
      email: SUPPORT_EMAIL,
      areaServed: "IN",
      availableLanguage: ["en", "hi"],
    },
  };
}

/** The JSON for a `<script type="application/ld+json">`, with `<` escaped so it can't close the tag. */
export function organizationJsonLdScript(): string {
  return JSON.stringify(organizationJsonLd()).replace(/</g, "\\u003c");
}
