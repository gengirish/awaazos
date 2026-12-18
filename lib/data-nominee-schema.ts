import { parsePhoneNumberFromString } from "libphonenumber-js";
import { z } from "zod";

import {
  MAX_NOMINEES,
  NOMINEE_EMAIL_MAX,
  NOMINEE_MESSAGES as M,
  NOMINEE_NAME_MAX,
  isBlankNominee,
  type NomineeInput,
} from "@/lib/data-nominee";

/** One nominee as saved: name, and email and/or phone in E.164 (rules in lib/data-nominee.ts). */
export type CleanNominee = { name: string; email: string | null; phone: string | null };

const nomineeRow = z.object({
  name: z.string().max(200).default(""),
  email: z.string().max(400).default(""),
  phone: z.string().max(40).default(""),
});

/**
 * `PUT /api/me/nominees` body: `{ nominees: [...] }`. Blank rows are dropped; each kept row needs a
 * name and an email or mobile, and its email may not be `ownEmail`. Issues carry the row index in
 * `path` (`["nominees", i, "phone"]`) so the form can show them under the right field.
 */
export function nomineeListSchema(ownEmail: string) {
  const own = ownEmail.trim().toLowerCase();
  return z
    .object({ nominees: z.array(nomineeRow).max(10) })
    .transform((body, ctx): CleanNominee[] => {
      const rows = body.nominees
        .map((n, index) => ({ n: n as NomineeInput, index }))
        .filter(({ n }) => !isBlankNominee(n));
      if (rows.length > MAX_NOMINEES) {
        ctx.addIssue({ code: "custom", path: ["nominees"], message: M.tooMany });
        return z.NEVER;
      }
      const out: CleanNominee[] = [];
      for (const { n, index } of rows) {
        const at = (field: string) => ["nominees", index, field];
        const name = n.name.trim().replace(/\s+/g, " ");
        const email = n.email.trim().toLowerCase();
        const phoneRaw = n.phone.trim();
        if (!name) ctx.addIssue({ code: "custom", path: at("name"), message: M.nameRequired });
        else if (name.length > NOMINEE_NAME_MAX) ctx.addIssue({ code: "custom", path: at("name"), message: M.nameTooLong });
        if (!email && !phoneRaw) ctx.addIssue({ code: "custom", path: at("email"), message: M.contactRequired });

        let cleanEmail: string | null = null;
        if (email) {
          if (email.length > NOMINEE_EMAIL_MAX || !z.email().safeParse(email).success) {
            ctx.addIssue({ code: "custom", path: at("email"), message: M.emailInvalid });
          } else if (own && email === own) {
            ctx.addIssue({ code: "custom", path: at("email"), message: M.notYourself });
          } else {
            cleanEmail = email;
          }
        }

        let cleanPhone: string | null = null;
        if (phoneRaw) {
          const parsed = parsePhoneNumberFromString(phoneRaw, "IN");
          if (!parsed?.isValid() || parsed.country !== "IN") {
            ctx.addIssue({ code: "custom", path: at("phone"), message: M.phoneInvalid });
          } else {
            cleanPhone = parsed.number;
          }
        }
        out.push({ name, email: cleanEmail, phone: cleanPhone });
      }
      return out;
    });
}
