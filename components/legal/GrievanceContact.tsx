import {
  BUSINESS_ADDRESS_LINES,
  BUSINESS_BRAND,
  BUSINESS_NAME,
  GRIEVANCE_EMAIL,
  GRIEVANCE_EMAIL_SUBJECT,
  GRIEVANCE_OFFICER_TITLE,
  SUPPORT_PHONE_DISPLAY,
  SUPPORT_PHONE_E164,
} from "@/lib/business-contact";

/** Who answers data questions and complaints (DPDP Rules), from lib/business-contact.ts. */
export function GrievanceContact() {
  return (
    <p>
      {GRIEVANCE_OFFICER_TITLE}, {BUSINESS_NAME} ({BUSINESS_BRAND})
      <br />
      Email:{" "}
      <a href={`mailto:${GRIEVANCE_EMAIL}?subject=${encodeURIComponent(GRIEVANCE_EMAIL_SUBJECT)}`}>{GRIEVANCE_EMAIL}</a>
      <br />
      Phone and WhatsApp: <a href={`tel:${SUPPORT_PHONE_E164}`}>{SUPPORT_PHONE_DISPLAY}</a>
      <br />
      Post: {BUSINESS_ADDRESS_LINES.join(", ")}
    </p>
  );
}
