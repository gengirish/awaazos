/**
 * Nominees (DPDP Act s. 14, Rules r. 14(4)): people a signed-in person names to use their data rights
 * for them if they die or can no longer act. Pure and zod-free, so the Settings form can import it;
 * the request schema is lib/data-nominee-schema.ts and the database side lib/data-nominee-server.ts.
 *
 * Rules:
 * 1. A nominee belongs to a login (`User`), not a store: the rights are the person's. Any signed-in
 *    person saves them in Settings → Account → Nominee (`/settings/nominee`).
 * 2. At most `MAX_NOMINEES`, each with a name and at least one way to reach them: an email or an
 *    Indian mobile. Not the person's own email: a nominee is someone else.
 * 3. A nominee gets the data rights only: a copy of the data, corrections, deleting the account
 *    (and with it a store they were the only owner of), and an answer to a complaint. Never the
 *    store, its orders or money, or a login (decided 2026-12-18; inheritance law covers those).
 * 4. We send the nominee nothing when they are saved: the person tells them. A nominee who writes
 *    to the Grievance Officer is checked against the saved name and contact, with proof of death or
 *    incapacity (docs/runbooks/NOMINEE_REQUEST.md).
 * 5. Saving replaces the whole list (`PUT /api/me/nominees`), for the session's user only: the
 *    route takes no user or nominee id, so there is nothing to forge.
 * 6. In the person's Download my data (account.json) and deleted with the login (cascade).
 * 7. A nominee's name, email and phone never reach a log line, Sentry or an error body; logs carry
 *    the count only.
 */

export const MAX_NOMINEES = 3;
export const NOMINEE_NAME_MAX = 80;
export const NOMINEE_EMAIL_MAX = 254;

export type NomineeInput = { name: string; email: string; phone: string };

/** A saved nominee as the Settings form shows it (phone in E.164 or empty). */
export type Nominee = { name: string; email: string | null; phone: string | null };

export const NOMINEE_MESSAGES = {
  nameRequired: "Enter your nominee's name.",
  nameTooLong: `Keep the name under ${NOMINEE_NAME_MAX} characters.`,
  contactRequired: "Add an email or a mobile number, so we can check it's them when they write to us.",
  emailInvalid: "Enter a valid email address.",
  phoneInvalid: "Enter a valid 10-digit Indian mobile number.",
  notYourself: "A nominee is someone else: use their email, not yours.",
  tooMany: `You can name up to ${MAX_NOMINEES} people.`,
} as const;

export const EMPTY_NOMINEE: NomineeInput = { name: "", email: "", phone: "" };

/** A row the person left completely blank is dropped, not an error. */
export function isBlankNominee(n: NomineeInput): boolean {
  return !n.name.trim() && !n.email.trim() && !n.phone.trim();
}
