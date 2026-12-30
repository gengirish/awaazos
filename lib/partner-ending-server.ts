/**
 * Database side of ending a partner's arrangement (lib/partner-ending.ts). Every
 * caller is a platform SUPER_ADMIN admin route. Never imported by client code.
 */
import { Prisma } from "@prisma/client";

import { AffiliateError, partnerSnapshot } from "@/lib/affiliate-server";
import { formatIstDate } from "@/lib/datetime";
import { sendPartnerFinalStatementEmail } from "@/lib/email";
import { finalStatementLines, isPartnerEndedBy, type PartnerEndInput } from "@/lib/partner-ending";
import { PARTNER_STATEMENT_PATH, PARTNER_TERMS_PATH } from "@/lib/partner-terms";
import { prisma } from "@/lib/prisma";
import { storeEarnings } from "@/lib/sales-earnings";
import { loadChargesByVendor } from "@/lib/sales-earnings-server";
import { appBaseUrl } from "@/lib/storefront-razorpay";

const notFound = () => new AffiliateError("not_found", 404);

/**
 * Records the end of a partner's arrangement (rules 1–4), in one transaction:
 * lock the partner row, check the typed code, refuse a second ending (409
 * `affiliate_already_ended`), snapshot the balance the way the pages compute it,
 * write the `AffiliateEnding` and stop the link (keeping an earlier stop date).
 * The email goes after the commit (`emailPartnerFinalStatement`).
 */
export async function endPartnership(
  affiliateId: string,
  input: PartnerEndInput,
  recordedById: string,
  now: Date = new Date(),
): Promise<{ endedAt: Date }> {
  try {
    return await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string; code: string; stoppedAt: Date | null }[]>`
        SELECT id, code, "stoppedAt" FROM affiliates WHERE id = ${affiliateId} FOR UPDATE`;
      const row = locked[0];
      if (!row) throw notFound();
      if (input.confirmCode !== row.code) throw new AffiliateError("confirm_code_mismatch", 400);
      const existing = await tx.affiliateEnding.findUnique({ where: { affiliateId }, select: { id: true } });
      if (existing) throw new AffiliateError("affiliate_already_ended", 409);

      const { balance, storeCount, payingStores } = await partnerSnapshot(tx, affiliateId, now);
      const ending = await tx.affiliateEnding.create({
        data: {
          affiliateId,
          endedBy: input.endedBy,
          // Rule 3: the reason is for a conduct ending; a stray one on the others is dropped, not emailed.
          reason: input.endedBy === "conduct" ? input.reason : null,
          recordedById,
          endedAt: now,
          earnedPaise: balance.earnedPaise,
          heldPaise: balance.heldPaise,
          paidPaise: balance.paidPaise,
          payablePaise: balance.payablePaise,
          storeCount,
          payingStores,
        },
        select: { endedAt: true },
      });
      if (!row.stoppedAt) {
        await tx.affiliate.update({ where: { id: affiliateId }, data: { stoppedAt: now }, select: { id: true } });
      }
      return ending;
    });
  } catch (err) {
    // Two admins at once: the unique index on affiliateId backs up the check above.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new AffiliateError("affiliate_already_ended", 409);
    }
    throw err;
  }
}

/**
 * Emails the final statement (rule 4) to the linked account's address, else the
 * partner's own email. 404 with no partner, 409 `not_ended` before an ending.
 * Never throws over delivery: `delivered` says whether the provider took it, and
 * `noAddress` that there was nowhere to send it.
 */
export async function emailPartnerFinalStatement(
  affiliateId: string,
  now: Date = new Date(),
): Promise<{ delivered: boolean; noAddress: boolean }> {
  const partner = await prisma.affiliate.findUnique({
    where: { id: affiliateId },
    select: {
      id: true,
      code: true,
      name: true,
      email: true,
      user: { select: { email: true } },
      ending: true,
      referrals: {
        orderBy: { createdAt: "asc" },
        select: { vendorId: true, shareBps: true, shareMonths: true, createdAt: true, vendor: { select: { name: true } } },
      },
      payouts: {
        orderBy: { paidAt: "asc" },
        select: { paidAt: true, grossPaise: true, tdsPaise: true, netPaise: true, reference: true },
      },
    },
  });
  if (!partner) throw notFound();
  const ending = partner.ending;
  if (!ending) throw new AffiliateError("not_ended", 409);
  const to = partner.user?.email ?? partner.email;
  if (!to) return { delivered: false, noAddress: true };

  const chargesByVendor = await loadChargesByVendor(partner.referrals.map((r) => r.vendorId));
  const stores = partner.referrals.map((r) => ({
    name: r.vendor.name,
    signedUpAt: r.createdAt,
    firstPaidAt:
      storeEarnings(chargesByVendor.get(r.vendorId) ?? [], { shareBps: r.shareBps, months: r.shareMonths })?.firstChargeAt ?? null,
    terms: { shareBps: r.shareBps, shareMonths: r.shareMonths },
  }));
  const lines = finalStatementLines(
    {
      partnerName: partner.name,
      code: partner.code,
      endedAt: ending.endedAt,
      endedBy: isPartnerEndedBy(ending.endedBy) ? ending.endedBy : "our_decision",
      reason: ending.reason,
      snapshot: ending,
      stores,
      payouts: partner.payouts,
    },
    formatIstDate,
  );
  const origin = appBaseUrl();
  const { delivered } = await sendPartnerFinalStatementEmail({
    to,
    name: partner.name,
    endedOn: formatIstDate(ending.endedAt),
    lines,
    statementUrl: `${origin}${PARTNER_STATEMENT_PATH}`,
    termsUrl: `${origin}${PARTNER_TERMS_PATH}`,
  });
  if (delivered) {
    await prisma.affiliateEnding.update({ where: { id: ending.id, affiliateId: partner.id }, data: { emailedAt: now } });
  }
  return { delivered, noAddress: false };
}
