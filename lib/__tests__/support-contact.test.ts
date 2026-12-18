import { describe, expect, it } from "vitest";

import { SUPPORT_EMAIL, SUPPORT_PHONE_E164 } from "@/lib/business-contact";
import {
  SUPPORT_INSTAGRAM_URL,
  supportContacts,
  supportFirstMessage,
  supportWhatsappUrl,
  type SupportTopic,
} from "@/lib/support-contact";
import { DETAILS_REQUIRED_MESSAGE } from "@/lib/legal-consent";
import { signUpSchema } from "@/lib/zod-auth";

const TOPICS: SupportTopic[] = ["about", "question", "store", "payment", "online-payments", "sign-in"];

describe("supportWhatsappUrl", () => {
  it("always goes to the support number, whatever the topic", () => {
    expect(SUPPORT_PHONE_E164).toBe("+918555960837");
    for (const topic of TOPICS) {
      expect(supportWhatsappUrl(topic)).toMatch(/^https:\/\/wa\.me\/918555960837\?text=/);
    }
  });

  it("fills in a different first message per topic", () => {
    const texts = TOPICS.map((t) => new URL(supportWhatsappUrl(t)).searchParams.get("text"));
    expect(new Set(texts).size).toBe(TOPICS.length);
    expect(texts[0]).toContain("know more");
  });

  it("adds the seller's public store link, and only a valid slug", () => {
    expect(supportFirstMessage("store", "ammas-kitchen")).toContain("My store: awaazdo.store/s/ammas-kitchen");
    expect(supportFirstMessage("store", null)).not.toContain("My store");
    expect(supportFirstMessage("store", "Bad Slug/../x")).not.toContain("My store");
    const text = new URL(supportWhatsappUrl("payment", "ammas-kitchen")).searchParams.get("text");
    expect(text).toContain("awaazdo.store/s/ammas-kitchen");
  });
});

describe("supportContacts", () => {
  it("puts WhatsApp first and offers email, phone, Instagram and the form", () => {
    const list = supportContacts("ammas-kitchen");
    expect(list.map((c) => c.id)).toEqual(["whatsapp", "email", "phone", "instagram", "form"]);
    expect(list[0]?.href).toBe(supportWhatsappUrl("store", "ammas-kitchen"));
    expect(list.find((c) => c.id === "email")?.href).toBe(`mailto:${SUPPORT_EMAIL}`);
    expect(list.find((c) => c.id === "instagram")?.href).toBe(SUPPORT_INSTAGRAM_URL);
    expect(list.find((c) => c.id === "form")?.href).toBe("/contact");
  });

  it("uses the product's own address and Instagram", () => {
    expect(SUPPORT_EMAIL).toBe("hello@awaazdo.store");
    expect(SUPPORT_INSTAGRAM_URL).toBe("https://www.instagram.com/awaazdo.store/");
  });
});

describe("signUpSchema: the two ticks", () => {
  const base = { email: "a@b.co", password: "password123", name: "A", stallName: "S", stallType: "STREET_FOOD" };
  it("requires both, each on its own", () => {
    expect(signUpSchema.safeParse(base).success).toBe(false);
    expect(signUpSchema.safeParse({ ...base, acceptedTerms: true }).success).toBe(false);
    expect(signUpSchema.safeParse({ ...base, acceptedPrivacy: true }).success).toBe(false);
    expect(signUpSchema.safeParse({ ...base, acceptedTerms: false, acceptedPrivacy: true }).success).toBe(false);
    expect(signUpSchema.safeParse({ ...base, acceptedTerms: true, acceptedPrivacy: true }).success).toBe(true);
  });

  it("names the missing tick in its error", () => {
    const r = signUpSchema.safeParse({ ...base, acceptedTerms: true, acceptedPrivacy: false });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path.join("."))).toEqual(["acceptedPrivacy"]);
    expect(r.error?.issues[0]?.message).toBe(DETAILS_REQUIRED_MESSAGE);
  });
});
