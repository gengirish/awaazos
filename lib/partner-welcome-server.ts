/**
 * Making a partner's sign-in link and, when the admin confirmed the address,
 * emailing it (lib/partner-welcome.ts). Never imported by client code.
 */
import { AFFILIATE_LOGIN_LINK_DAYS, affiliateLinkPath } from "@/lib/affiliate";
import { AffiliateError } from "@/lib/affiliate-server";
import { formatIstDate } from "@/lib/datetime";
import { sendPartnerWelcomeEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { createPartnerLoginLink } from "@/lib/partner-login-server";
import { PARTNER_TERMS_PATH, partnerTermsAccepting } from "@/lib/partner-terms";
import { partnerWelcomeLines, sameEmail } from "@/lib/partner-welcome";
import { prisma } from "@/lib/prisma";
import { appBaseUrl } from "@/lib/storefront-razorpay";

export type PartnerSignInLinkResult = {
  url: string;
  expiresAt: Date;
  /** null = not asked to email; false = asked, the send failed. */
  emailed: boolean | null;
};

export async function makePartnerSignInLink(
  affiliateId: string,
  input: { confirmEmail?: string },
  now: Date = new Date(),
): Promise<PartnerSignInLinkResult> {
  const wantsEmail = input.confirmEmail !== undefined;
  const partner = await prisma.affiliate.findUnique({
    where: { id: affiliateId },
    select: {
      name: true,
      code: true,
      email: true,
      shareBps: true,
      shareMonths: true,
      userId: true,
      ending: { select: { id: true } },
    },
  });
  if (!partner) throw new AffiliateError("not_found", 404);
  // Rule 2: refuse before the new link voids the old one.
  if (wantsEmail) {
    if (partner.ending) throw new AffiliateError("affiliate_ended", 409);
    if (!partner.email) throw new AffiliateError("no_partner_email", 409);
    if (!sameEmail(partner.email, input.confirmEmail)) throw new AffiliateError("partner_email_changed", 409);
  }

  const link = await createPartnerLoginLink(affiliateId, now);
  if (!wantsEmail || !partner.email) return { ...link, emailed: null };

  const base = appBaseUrl();
  const lines = partnerWelcomeLines({
    partnerName: partner.name,
    terms: { shareBps: partner.shareBps, shareMonths: partner.shareMonths },
    partnerLinkUrl: `${base}${affiliateLinkPath(partner.code)}`,
    signInUrl: link.url,
    expiresOn: formatIstDate(link.expiresAt),
    linkDays: AFFILIATE_LOGIN_LINK_DAYS,
    hadLogin: partner.userId !== null,
    termsUrl: `${base}${PARTNER_TERMS_PATH}`,
    termsAccepting: partnerTermsAccepting(env.PARTNER_TERMS_ACCEPTING),
  });
  const { delivered } = await sendPartnerWelcomeEmail({
    to: partner.email.trim(),
    name: partner.name,
    lines,
    signInUrl: link.url,
  });
  return { ...link, emailed: delivered };
}
