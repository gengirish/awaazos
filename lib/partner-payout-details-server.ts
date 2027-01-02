/**
 * A partner's payout details, database side. Rules in lib/partner-payout-details.ts.
 * Plaintext exists only inside these functions: it is encrypted before the write
 * and decrypted only for a recorded reveal. Nothing here logs a value.
 */
import type { Prisma } from "@prisma/client";

import { AffiliateError } from "@/lib/affiliate-server";
import { env } from "@/lib/env";
import {
  maskAccountNumber,
  maskUpiId,
  panLast4,
  payoutDetailsAad,
  payoutDetailsView,
  payoutDetailsViewSelect,
  type PayToInput,
  type PayoutDetailsView,
  type TaxInput,
} from "@/lib/partner-payout-details";
import { prisma } from "@/lib/prisma";
import { decryptWithKey, encryptWithKey, parseSecretBoxKey } from "@/lib/secret-box";

/** PARTNER_DETAILS_ENCRYPTION_KEY as 32 bytes; 503 `payout_details_unavailable` when unset or malformed. */
function partnerDetailsKey(): Buffer {
  const raw = env.PARTNER_DETAILS_ENCRYPTION_KEY;
  if (!raw) throw new AffiliateError("payout_details_unavailable", 503);
  try {
    return parseSecretBoxKey(raw);
  } catch {
    throw new AffiliateError("payout_details_unavailable", 503);
  }
}

/** True when payout details can be saved and revealed. Never throws. */
export function isPartnerDetailsConfigured(): boolean {
  try {
    partnerDetailsKey();
    return true;
  } catch {
    return false;
  }
}

/** The masked view for one partner, or null when they have entered nothing. */
export async function loadPayoutDetailsView(affiliateId: string): Promise<PayoutDetailsView | null> {
  const row = await prisma.affiliatePayoutDetails.findUnique({
    where: { affiliateId },
    select: payoutDetailsViewSelect,
  });
  return payoutDetailsView(row);
}

export type SavedPayoutDetails = {
  view: PayoutDetailsView;
  /** Where the "details changed" email goes: the signed-in account's own address. */
  notify: { to: string; name: string };
};

/**
 * Saves the signed-in account's partner's payout details (rule 1). Each part sent
 * replaces that part; a part left out is untouched. Replacing an existing pay-to
 * account sets `accountChangedAt` (rule 4). 404 when the account has no partner.
 */
export async function savePartnerPayoutDetails(
  userId: string,
  input: { payTo?: PayToInput; tax?: TaxInput },
  now: Date = new Date(),
): Promise<SavedPayoutDetails> {
  const key = partnerDetailsKey();
  const partner = await prisma.affiliate.findUnique({
    where: { userId },
    select: { id: true, name: true, user: { select: { email: true } } },
  });
  if (!partner || !partner.user) throw new AffiliateError("not_found", 404);
  const id = partner.id;

  const data: Prisma.AffiliatePayoutDetailsUncheckedUpdateInput = {};
  if (input.payTo) {
    const p = input.payTo;
    const plain = p.method === "upi" ? p.upiId : p.accountNumber;
    Object.assign(data, {
      method: p.method,
      accountEnc: encryptWithKey(plain, key, payoutDetailsAad(id, "account")),
      accountMasked: p.method === "upi" ? maskUpiId(p.upiId) : maskAccountNumber(p.accountNumber),
      holderName: p.method === "bank" ? p.holderName : null,
      ifsc: p.method === "bank" ? p.ifsc : null,
      accountRemovedAt: null,
    });
  }
  if (input.tax) {
    const t = input.tax;
    Object.assign(data, {
      panEnc: encryptWithKey(t.pan, key, payoutDetailsAad(id, "pan")),
      panLast4: panLast4(t.pan),
      panName: t.panName,
      gstin: t.gstin ? t.gstin : null,
    });
  }

  const row = await prisma.$transaction(async (tx) => {
    // One save at a time per partner, so "was there an account before?" is read once.
    await tx.$queryRaw`SELECT id FROM affiliates WHERE id = ${id} FOR UPDATE`;
    const before = await tx.affiliatePayoutDetails.findUnique({
      where: { affiliateId: id },
      select: { method: true, accountRemovedAt: true },
    });
    const replacing = input.payTo !== undefined && before !== null && (before.method !== null || before.accountRemovedAt !== null);
    const write = replacing ? { ...data, accountChangedAt: now } : data;
    return tx.affiliatePayoutDetails.upsert({
      where: { affiliateId: id },
      create: { ...(write as Prisma.AffiliatePayoutDetailsUncheckedCreateInput), affiliateId: id },
      update: write,
      select: payoutDetailsViewSelect,
    });
  });

  return { view: payoutDetailsView(row)!, notify: { to: partner.user.email, name: partner.name } };
}

export type RevealedPayoutDetails = {
  payTo:
    | { method: "upi"; upiId: string }
    | { method: "bank"; accountNumber: string; holderName: string; ifsc: string }
    | null;
  tax: { pan: string; panName: string; gstin: string | null } | null;
  accountChangedAt: Date | null;
};

/**
 * The full details for one payout (rule 3). Writes the reveal record first; a
 * partner with nothing entered is 404 `no_payout_details` and records nothing.
 */
export async function revealPartnerPayoutDetails(
  affiliateId: string,
  revealedById: string,
  now: Date = new Date(),
): Promise<RevealedPayoutDetails> {
  const key = partnerDetailsKey();
  const row = await prisma.$transaction(async (tx) => {
    const found = await tx.affiliatePayoutDetails.findUnique({
      where: { affiliateId },
      select: {
        method: true,
        accountEnc: true,
        holderName: true,
        ifsc: true,
        accountChangedAt: true,
        panEnc: true,
        panName: true,
        gstin: true,
      },
    });
    if (!found || (!found.accountEnc && !found.panEnc)) throw new AffiliateError("no_payout_details", 404);
    await tx.affiliatePayoutDetailsReveal.create({ data: { affiliateId, revealedById, revealedAt: now } });
    return found;
  });

  let payTo: RevealedPayoutDetails["payTo"] = null;
  if (row.accountEnc && row.method) {
    const plain = decryptWithKey(row.accountEnc, key, payoutDetailsAad(affiliateId, "account"));
    payTo =
      row.method === "upi"
        ? { method: "upi", upiId: plain }
        : { method: "bank", accountNumber: plain, holderName: row.holderName ?? "", ifsc: row.ifsc ?? "" };
  }
  const tax = row.panEnc
    ? { pan: decryptWithKey(row.panEnc, key, payoutDetailsAad(affiliateId, "pan")), panName: row.panName ?? "", gstin: row.gstin }
    : null;
  return { payTo, tax, accountChangedAt: row.accountChangedAt };
}
