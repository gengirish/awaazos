/**
 * Who runs the product and how to reach them: the registered business on the GST
 * certificate, shown on /contact and the legal pages (Razorpay's website review
 * reads them), and the product's own channels (email, WhatsApp, Instagram).
 * Every support link in the app reads these: lib/support-contact.ts builds the
 * links. Pure constants, safe in client components.
 */

/** Registered trade name on the GST certificate; "IntelliForge AI" is the brand. */
export const BUSINESS_NAME = "IntelliForge Digital Services";
export const BUSINESS_BRAND = "IntelliForge AI";
export const BUSINESS_PROPRIETOR = "Girish Basavaraj Hiremath";
export const BUSINESS_GSTIN = "36ADQPH9644E1Z7";

/** The product's own domain, as a seller reads it in a store link. */
export const PRODUCT_DOMAIN = "awaazdo.store";

/** Shown everywhere, the contact form's inbox, and Reply-To on seller emails. */
export const SUPPORT_EMAIL = "hello@awaazdo.store";
/** Calls and WhatsApp chats both reach this number. */
export const SUPPORT_PHONE_E164 = "+918555960837";
export const SUPPORT_PHONE_DISPLAY = "+91 85559 60837";

/** The product's Instagram account, stored bare like a seller's handle (lib/instagram.ts). */
export const SUPPORT_INSTAGRAM_HANDLE = "awaazdo.store";

export const BUSINESS_ADDRESS_LINES = [
  "Vamsiram's Jyothi Granules, Tower-2",
  "Kondapur Main Road, Opp. Chirec School",
  "Laxmi Nagar, Kondapur",
  "Hyderabad, Telangana 500084",
] as const;

/**
 * DPDP grievance contact: the Rules ask us to publish who answers a person's
 * questions about their data. A role, not a named person (decided 2026-12-15),
 * reached through the support inbox and phone above. Shown by
 * components/legal/GrievanceContact.tsx on /legal/dpdp-rights and linked from the
 * Privacy Policy. The times are what /legal/dpdp-rights promises; the Rules allow
 * at most 90 days to resolve a grievance.
 */
export const GRIEVANCE_OFFICER_TITLE = "Grievance Officer";
export const GRIEVANCE_EMAIL = SUPPORT_EMAIL;
export const GRIEVANCE_ACK_HOURS = 72;
export const GRIEVANCE_ANSWER_DAYS = 30;
/** Pre-filled subject, so a data request stands out in the shared inbox. */
export const GRIEVANCE_EMAIL_SUBJECT = "Data request";
