/**
 * Every way to reach the AwaazDo team, and the one builder for its links: the
 * landing page's "Chat with us" button and footer, /contact, Help and Settings,
 * and the "contact support" lines on billing, payments and sign-in screens.
 * Numbers and addresses come from lib/business-contact.ts, so they change in
 * one place. Pure and client-safe.
 *
 * Each WhatsApp link opens the visitor's own WhatsApp with a first message
 * that says where they came from (`SupportTopic`). A signed-in seller's message
 * carries their public store link, so we know who is asking. Nothing else goes
 * into it: never a buyer's details, never anything private to the store.
 */
import { BRAND_NAME } from "@/lib/brand";
import {
  PRODUCT_DOMAIN,
  SUPPORT_EMAIL,
  SUPPORT_INSTAGRAM_HANDLE,
  SUPPORT_PHONE_DISPLAY,
  SUPPORT_PHONE_E164,
} from "@/lib/business-contact";

/** Where the chat started: picks the first message. */
export type SupportTopic = "about" | "question" | "store" | "payment" | "online-payments" | "sign-in";

const FIRST_MESSAGE: Record<SupportTopic, string> = {
  about: `Hi! I'd like to know more about ${BRAND_NAME} for my store.`,
  question: `Hi! I have a question about ${BRAND_NAME}.`,
  store: `Hi! I need help with my ${BRAND_NAME} store.`,
  payment: `Hi! I had a problem with a payment on ${BRAND_NAME}.`,
  "online-payments": `Hi! I'd like to switch on online payments for my ${BRAND_NAME} store.`,
  "sign-in": `Hi! I can't sign in to my ${BRAND_NAME} store.`,
};

// Same rule as lib/store-handle.ts; anything else is left out of the message.
const SLUG = /^[a-z0-9-]{1,60}$/;

/** The first message for a topic, with the seller's store link when there is one. */
export function supportFirstMessage(topic: SupportTopic, storeSlug?: string | null): string {
  const text = FIRST_MESSAGE[topic];
  return storeSlug && SLUG.test(storeSlug) ? `${text}\nMy store: ${PRODUCT_DOMAIN}/s/${storeSlug}` : text;
}

/** wa.me link to the support number with the topic's first message filled in. */
export function supportWhatsappUrl(topic: SupportTopic, storeSlug?: string | null): string {
  return `https://wa.me/${SUPPORT_PHONE_E164.slice(1)}?text=${encodeURIComponent(supportFirstMessage(topic, storeSlug))}`;
}

export const SUPPORT_INSTAGRAM_URL = `https://www.instagram.com/${SUPPORT_INSTAGRAM_HANDLE}/`;
export const SUPPORT_MAILTO = `mailto:${SUPPORT_EMAIL}`;

export type SupportContact = {
  id: "whatsapp" | "email" | "phone" | "instagram" | "form";
  label: string;
  detail: string;
  href: string;
  /** Leaves the app (WhatsApp, mail, phone, Instagram). */
  external: boolean;
};

/** The "Contact support" rows for a signed-in seller (Help and Settings), WhatsApp first. */
export function supportContacts(storeSlug?: string | null): SupportContact[] {
  return [
    {
      id: "whatsapp",
      label: "Chat on WhatsApp",
      detail: "Fastest way to reach us",
      href: supportWhatsappUrl("store", storeSlug),
      external: true,
    },
    { id: "email", label: "Email support", detail: SUPPORT_EMAIL, href: SUPPORT_MAILTO, external: true },
    { id: "phone", label: "Call us", detail: SUPPORT_PHONE_DISPLAY, href: `tel:${SUPPORT_PHONE_E164}`, external: true },
    {
      id: "instagram",
      label: "Follow us on Instagram",
      detail: `Tips and new features, @${SUPPORT_INSTAGRAM_HANDLE}`,
      href: SUPPORT_INSTAGRAM_URL,
      external: true,
    },
    { id: "form", label: "Send a message", detail: "Use the contact form", href: "/contact", external: false },
  ];
}
