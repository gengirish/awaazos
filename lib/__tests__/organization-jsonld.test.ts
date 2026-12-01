import { describe, expect, it } from "vitest";

import { BRAND_NAME } from "@/lib/brand";
import { organizationJsonLd, organizationJsonLdScript } from "@/lib/organization-jsonld";

describe("organizationJsonLd", () => {
  it("names the product with its Instagram, email and support number", () => {
    const ld = organizationJsonLd();
    expect(ld.name).toBe(BRAND_NAME);
    expect(ld.url).toBe("https://awaazdo.store");
    expect(ld.sameAs).toEqual(["https://www.instagram.com/awaazdo.store/"]);
    expect(ld.contactPoint.telephone).toBe("+918555960837");
    expect(ld.contactPoint.email).toBe("hello@awaazdo.store");
  });

  it("is safe inside a script tag", () => {
    const text = organizationJsonLdScript();
    expect(text).not.toContain("<");
    expect(JSON.parse(text)).toEqual(organizationJsonLd());
  });
});
