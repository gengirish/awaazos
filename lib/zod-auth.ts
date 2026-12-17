import { StallType } from "@prisma/client";
import { parsePhoneNumberFromString } from "libphonenumber-js";
import { z } from "zod";

import { STALL_TYPE_OTHER_MESSAGE, stallTypeOtherSchema } from "@/lib/stall-type";
import { storeHandleSchema } from "@/lib/store-handle";

export const signInSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
});

export const signUpSchema = z
  .object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(120),
  stallName: z.string().trim().min(1).max(120),
  // The store link (/s/<handle>), chosen by the owner. Omitted → a random
  // suffix on the store name (lib/store-slug.ts), for older clients.
  storeHandle: storeHandleSchema.optional(),
  stallType: z.nativeEnum(StallType),
  // Required when stallType is OTHER ("Pickles & podis"); ignored otherwise.
  stallTypeOther: z.string().max(200).optional(),
  phone: z
    .string()
    .optional()
    .refine(
      (val) => {
        if (val == null || val.trim() === "") return true;
        const parsed = parsePhoneNumberFromString(val.trim(), "IN");
        return Boolean(parsed?.isValid() && parsed.country === "IN");
      },
      { message: "Enter a valid +91 Indian mobile number" },
    ),
  // Referral code from `/sign-up?ref=<slug>` (lib/referral.ts). Free text on
  // purpose: a bad code is ignored by the register route, never a 400.
  ref: z.string().max(80).optional(),
  // When that code's link was opened (ms), so a partner link opened later wins
  // (lib/affiliate.ts rule 3). Missing = older than any partner link.
  refAt: z.number().int().nonnegative().optional(),
  // Ticked "I agree to the Terms and Privacy Policy". Required on every call (the
  // form, demo seeding, e2e) so it can never be skipped; nothing is stored.
  acceptedTerms: z.literal(true, { message: "Confirm you’re 18 or older and accept the Terms and Privacy Policy to continue." }),
  })
  .superRefine((v, ctx) => {
    if (v.stallType === "OTHER" && !stallTypeOtherSchema.safeParse(v.stallTypeOther ?? "").success) {
      ctx.addIssue({ code: "custom", path: ["stallTypeOther"], message: STALL_TYPE_OTHER_MESSAGE });
    }
  });
