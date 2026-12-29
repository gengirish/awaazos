/**
 * Database side of the partner terms (lib/partner-terms.ts): recording an
 * acceptance and emailing the partner their copy. Keyed on the signed-in account
 * only (Affiliate.userId), so a partner can't name another partner's id. Never
 * imported by client code.
 */
import { Prisma } from "@prisma/client";

import { AffiliateError } from "@/lib/affiliate-server";
import { formatIstDate } from "@/lib/datetime";
import { sendPartnerTermsEmail } from "@/lib/email";
import {
  PARTNER_STATEMENT_PATH,
  PARTNER_TERMS_PATH,
  PARTNER_TERMS_SECTIONS,
  PARTNER_TERMS_VERSION,
  partnerConfirmationFacts,
} from "@/lib/partner-terms";
import { prisma } from "@/lib/prisma";
import { appBaseUrl } from "@/lib/storefront-razorpay";

export type TermsAcceptanceView = { version: string; acceptedAt: Date; emailedAt: Date | null };

const versionChanged = () =>
  new AffiliateError("terms_version_changed", 409, { currentVersion: PARTNER_TERMS_VERSION });

/**
 * Record that the account's partner accepts `version` (rule 2). `version` must be
 * the current one, so a page left open across a change can't accept text it
 * didn't show. Idempotent: accepting again returns the first record.
 */
export async function acceptPartnerTerms(
  userId: string,
  version: string,
  now: Date = new Date(),
): Promise<{ acceptance: TermsAcceptanceView; alreadyAccepted: boolean }> {
  const partner = await prisma.affiliate.findUnique({
    where: { userId },
    select: { id: true, shareBps: true, shareMonths: true, ending: { select: { id: true } } },
  });
  if (!partner) throw new AffiliateError("not_found", 404);
  // An ended arrangement (lib/partner-ending.ts) takes no new acceptance; the old record stays.
  if (partner.ending) throw new AffiliateError("affiliate_ended", 409);
  if (version !== PARTNER_TERMS_VERSION) throw versionChanged();

  const select = { version: true, acceptedAt: true, emailedAt: true } as const;
  try {
    const acceptance = await prisma.affiliateTermsAcceptance.create({
      data: {
        affiliateId: partner.id,
        version,
        userId,
        shareBps: partner.shareBps,
        shareMonths: partner.shareMonths,
        acceptedAt: now,
      },
      select,
    });
    return { acceptance, alreadyAccepted: false };
  } catch (err) {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== "P2002") throw err;
    const acceptance = await prisma.affiliateTermsAcceptance.findUniqueOrThrow({
      where: { affiliateId_version: { affiliateId: partner.id, version } },
      select,
    });
    return { acceptance, alreadyAccepted: true };
  }
}

/**
 * Email the account's partner their copy of the current terms and their
 * acceptance record (rule 3), to the account's own address. 404 with no partner,
 * 409 `terms_not_accepted` before they accept the current version. Never throws
 * over delivery: `delivered` says whether the provider took it.
 */
export async function emailPartnerTermsCopy(userId: string, now: Date = new Date()): Promise<{ delivered: boolean }> {
  const partner = await prisma.affiliate.findUnique({
    where: { userId },
    select: {
      id: true,
      code: true,
      name: true,
      user: { select: { email: true } },
      termsAcceptances: {
        where: { version: PARTNER_TERMS_VERSION },
        select: { id: true, version: true, acceptedAt: true, shareBps: true, shareMonths: true },
      },
    },
  });
  if (!partner) throw new AffiliateError("not_found", 404);
  const acceptance = partner.termsAcceptances[0];
  if (!acceptance) throw new AffiliateError("terms_not_accepted", 409, { currentVersion: PARTNER_TERMS_VERSION });
  const to = partner.user?.email;
  if (!to) return { delivered: false };

  const origin = appBaseUrl();
  const { delivered } = await sendPartnerTermsEmail({
    to,
    name: partner.name,
    facts: partnerConfirmationFacts(
      {
        partnerName: partner.name,
        code: partner.code,
        version: acceptance.version,
        acceptedAt: acceptance.acceptedAt,
        terms: { shareBps: acceptance.shareBps, shareMonths: acceptance.shareMonths },
      },
      formatIstDate,
    ),
    sections: PARTNER_TERMS_SECTIONS,
    version: acceptance.version,
    statementUrl: `${origin}${PARTNER_STATEMENT_PATH}`,
    termsUrl: `${origin}${PARTNER_TERMS_PATH}`,
  });
  if (delivered) {
    await prisma.affiliateTermsAcceptance.update({
      where: { id: acceptance.id, affiliateId: partner.id },
      data: { emailedAt: now },
    });
  }
  return { delivered };
}
