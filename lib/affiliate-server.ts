/**
 * Database side of lib/affiliate.ts (partners). Cross-tenant by nature: every
 * caller must already be a platform SUPER_ADMIN (the admin routes and page), or
 * be the sign-up transaction, except `loadPartnerDashboard`, which reads only the
 * partner linked to the signed-in account (rule 10). Never imported by client code.
 */
import { Prisma } from "@prisma/client";

import {
  affiliateBalance,
  archiveBlock,
  decodeViaCookie,
  isSelfReferral,
  partnerStoreStatus,
  payoutBlock,
  type AffiliateBalance,
  type AffiliateCreateInput,
  type AffiliatePayoutInput,
  type AffiliateTerms,
  type AffiliateUpdateInput,
  type PartnerStoreStatus,
} from "@/lib/affiliate";
import { isPartnerEndedBy, type PartnerEndedBy } from "@/lib/partner-ending";
import { payoutDetailsView, payoutDetailsViewSelect, type PayoutDetailsView } from "@/lib/partner-payout-details";
import { billingAccess } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { storeEarnings, type SalesCharge, type StoreEarnings } from "@/lib/sales-earnings";
import { loadChargesByVendor } from "@/lib/sales-earnings-server";

type Tx = Prisma.TransactionClient;

export class AffiliateError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    /** Extra fields for the JSON body (no PII), e.g. the recomputed `payablePaise`. */
    public readonly details: Record<string, number | string> = {},
  ) {
    super(code);
  }
}

const notFound = () => new AffiliateError("not_found", 404);

// ─── Sign-up ───────────────────────────────────────────────────────────

export type SignUpPartner = AffiliateTerms & { id: string; openedAt: number };

/**
 * Rule 2: the partner behind an `awz_via` cookie value, or null when the cookie is
 * missing, malformed or expired, the code is unknown, the partner is stopped or
 * archived (rule 9), or the person signing up is the partner. Never throws for a bad cookie.
 */
export async function resolvePartnerForSignUp(
  cookieValue: string | null | undefined,
  signUp: { email: string; phone: string | null | undefined },
  db: Tx | typeof prisma = prisma,
  now: number = Date.now(),
): Promise<SignUpPartner | null> {
  const via = decodeViaCookie(cookieValue, now);
  if (!via) return null;
  const partner = await db.affiliate.findUnique({
    where: { code: via.code },
    select: {
      id: true,
      email: true,
      phone: true,
      shareBps: true,
      shareMonths: true,
      stoppedAt: true,
      archivedAt: true,
      ending: { select: { id: true } },
    },
  });
  if (!partner || partner.stoppedAt || partner.archivedAt || partner.ending) return null;
  if (isSelfReferral(partner, signUp)) return null;
  return { id: partner.id, shareBps: partner.shareBps, shareMonths: partner.shareMonths, openedAt: via.at };
}

/** Writes the store's one `AffiliateReferral`, copying the partner's terms (rule 4). Inside the sign-up transaction. */
export async function recordPartnerReferral(tx: Tx, vendorId: string, partner: SignUpPartner): Promise<void> {
  await tx.affiliateReferral.create({
    data: { vendorId, affiliateId: partner.id, shareBps: partner.shareBps, shareMonths: partner.shareMonths },
  });
}

// ─── Admin writes ──────────────────────────────────────────────────────

export async function createAffiliate(input: AffiliateCreateInput, createdById: string) {
  try {
    return await prisma.affiliate.create({
      data: {
        code: input.code,
        name: input.name,
        email: input.email,
        phone: input.phone,
        shareBps: input.sharePercent,
        shareMonths: input.shareMonths,
        note: input.note,
        createdById,
      },
      select: { id: true, code: true },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new AffiliateError("affiliate_code_taken", 409);
    }
    throw err;
  }
}

/** Changes the partner's details and terms for future sign-ups; stores already brought keep theirs. */
export async function updateAffiliate(id: string, input: AffiliateUpdateInput, now: Date = new Date()) {
  const data: Prisma.AffiliateUpdateInput = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.email !== undefined) data.email = input.email;
  if (input.phone !== undefined) data.phone = input.phone;
  if (input.sharePercent !== undefined) data.shareBps = input.sharePercent;
  if (input.shareMonths !== undefined) data.shareMonths = input.shareMonths;
  if (input.note !== undefined) data.note = input.note;
  if (input.stopped !== undefined) data.stoppedAt = input.stopped ? now : null;
  if (input.stopped === false) {
    // lib/partner-ending.ts rule 1: an ended partner's link stays stopped.
    const ended = await prisma.affiliateEnding.findUnique({ where: { affiliateId: id }, select: { id: true } });
    if (ended) throw new AffiliateError("affiliate_ended", 409);
  }
  try {
    return await prisma.affiliate.update({ where: { id }, data, select: { id: true } });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") throw notFound();
    throw err;
  }
}

/** The IST calendar day "2026-12-05" → noon IST that day, so the date reads the same in any zone. Null if not a real day. */
export function istNoon(day: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const at = new Date(Date.UTC(y, mo - 1, d, 6, 30));
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d) return null;
  return at;
}

/**
 * Records a payout (rule 8), all inside one transaction:
 *
 * 1. lock the partner row (`FOR UPDATE`), so a second payout for them waits here
 *    and then sees this one in its balance;
 * 2. refuse a transfer reference this partner already has (any case);
 * 3. recompute payable now from the database, the same way the page does
 *    (`partnerStores` + `affiliateBalance`), never from the request;
 * 4. refuse when it is under the minimum or the amount is over it (409, with
 *    the recomputed `payablePaise` so the form can say how much).
 *
 * The unique index on (affiliateId, reference) backs up step 2.
 */
export async function recordAffiliatePayout(
  affiliateId: string,
  input: AffiliatePayoutInput,
  recordedById: string,
  now: Date = new Date(),
) {
  const paidAt = istNoon(input.paidOn);
  // A day that doesn't exist, or one after today in IST.
  if (!paidAt || paidAt.getTime() > now.getTime() + 24 * 60 * 60 * 1000) {
    throw new AffiliateError("bad_paid_on", 400);
  }
  try {
    return await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM affiliates WHERE id = ${affiliateId} FOR UPDATE`;
      if (locked.length === 0) throw notFound();

      const sameReference = await tx.affiliatePayout.findFirst({
        where: { affiliateId, reference: { equals: input.reference, mode: "insensitive" } },
        select: { id: true },
      });
      if (sameReference) throw new AffiliateError("payout_reference_taken", 409);

      const { payablePaise } = await partnerBalance(tx, affiliateId, now);
      const block = payoutBlock(input.grossRupees, payablePaise);
      if (block) throw new AffiliateError(block, 409, { payablePaise });

      return tx.affiliatePayout.create({
        data: {
          affiliateId,
          grossPaise: input.grossRupees,
          tdsPaise: input.tdsRupees,
          netPaise: input.grossRupees - input.tdsRupees,
          method: input.method,
          reference: input.reference,
          paidAt,
          note: input.note,
          recordedById,
        },
        select: { id: true },
      });
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new AffiliateError("payout_reference_taken", 409);
    }
    throw err;
  }
}

/** One partner's balance, recomputed from the database the same way the page does. */
async function partnerBalance(tx: Tx, affiliateId: string, now: Date): Promise<AffiliateBalance> {
  const referrals = await tx.affiliateReferral.findMany({
    where: { affiliateId },
    select: { vendorId: true, shareBps: true, shareMonths: true },
  });
  const payouts = await tx.affiliatePayout.findMany({ where: { affiliateId }, select: { grossPaise: true } });
  const chargesByVendor = await loadChargesByVendor(
    referrals.map((r) => r.vendorId),
    tx,
  );
  const lines = partnerStores(referrals, chargesByVendor).flatMap((s) => s.earnings?.lines ?? []);
  return affiliateBalance(lines, payouts, now);
}

/**
 * The balance and store counts at this moment, for an ending's snapshot
 * (lib/partner-ending.ts rule 4). Same reads as the page and the payout guard.
 */
export async function partnerSnapshot(tx: Tx, affiliateId: string, now: Date) {
  const referrals = await tx.affiliateReferral.findMany({
    where: { affiliateId },
    select: { vendorId: true, shareBps: true, shareMonths: true },
  });
  const payouts = await tx.affiliatePayout.findMany({ where: { affiliateId }, select: { grossPaise: true } });
  const chargesByVendor = await loadChargesByVendor(
    referrals.map((r) => r.vendorId),
    tx,
  );
  const stores = partnerStores(referrals, chargesByVendor);
  const balance = affiliateBalance(
    stores.flatMap((s) => s.earnings?.lines ?? []),
    payouts,
    now,
  );
  return { balance, storeCount: stores.length, payingStores: stores.filter((s) => s.earnings !== null).length };
}

/**
 * Archives a partner (rule 9), or restores one with `archived: false`. Archiving
 * locks the row, recomputes the balance and refuses (409 `affiliate_has_balance`,
 * with the amounts) while anything is payable or held. Archiving twice keeps the
 * first date. Nothing is deleted but the pay-to account (lib/partner-payout-details.ts rule 6).
 */
export async function setAffiliateArchived(affiliateId: string, archived: boolean, now: Date = new Date()) {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string; archivedAt: Date | null }[]>`
      SELECT id, "archivedAt" FROM affiliates WHERE id = ${affiliateId} FOR UPDATE`;
    const row = locked[0];
    if (!row) throw notFound();
    if (!archived) {
      return tx.affiliate.update({ where: { id: affiliateId }, data: { archivedAt: null }, select: { id: true, archivedAt: true } });
    }
    if (row.archivedAt) return { id: row.id, archivedAt: row.archivedAt };

    const balance = await partnerBalance(tx, affiliateId, now);
    const block = archiveBlock(balance);
    if (block) throw new AffiliateError(block, 409, { payablePaise: balance.payablePaise, heldPaise: balance.heldPaise });
    // lib/partner-payout-details.ts rule 6: the pay-to account goes; PAN, its name and GSTIN stay.
    await tx.affiliatePayoutDetails.updateMany({
      where: { affiliateId, method: { not: null } },
      data: { method: null, accountEnc: null, accountMasked: null, holderName: null, ifsc: null, accountRemovedAt: now },
    });
    return tx.affiliate.update({ where: { id: affiliateId }, data: { archivedAt: now }, select: { id: true, archivedAt: true } });
  });
}

/** Removes a payout recorded by mistake. Compound where: the payout must be this partner's. */
export async function deleteAffiliatePayout(affiliateId: string, payoutId: string): Promise<void> {
  const res = await prisma.affiliatePayout.deleteMany({ where: { id: payoutId, affiliateId } });
  if (res.count === 0) throw notFound();
}

// ─── Report ────────────────────────────────────────────────────────────

type StoreTerms = { vendorId: string; shareBps: number; shareMonths: number | null };

/**
 * Each referral's earnings on its own snapshotted terms (rule 4), in the same
 * order. The page's balance and the payout guard's both come from here.
 */
function partnerStores(
  referrals: readonly StoreTerms[],
  chargesByVendor: Map<string, SalesCharge[]>,
): Pick<PartnerStore, "terms" | "earnings" | "earnedPaise">[] {
  return referrals.map((r) => {
    const earnings = storeEarnings(chargesByVendor.get(r.vendorId) ?? [], { shareBps: r.shareBps, months: r.shareMonths });
    return {
      terms: { shareBps: r.shareBps, shareMonths: r.shareMonths },
      earnings,
      earnedPaise: earnings?.lines.reduce((sum, l) => sum + l.sharePaise, 0) ?? 0,
    };
  });
}

export type PartnerStore = {
  vendorId: string;
  name: string;
  slug: string;
  signedUpAt: Date;
  terms: AffiliateTerms;
  /** Null until the store's first charge. */
  earnings: StoreEarnings | null;
  earnedPaise: number;
};

export type PartnerPayoutRow = {
  id: string;
  grossPaise: number;
  tdsPaise: number;
  netPaise: number;
  method: string;
  reference: string;
  paidAt: Date;
  note: string | null;
};

export type PartnerReport = {
  id: string;
  code: string;
  name: string;
  email: string | null;
  phone: string | null;
  note: string | null;
  terms: AffiliateTerms;
  stoppedAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
  stores: PartnerStore[];
  payingStores: number;
  balance: AffiliateBalance;
  payouts: PartnerPayoutRow[];
  /** The account that opens /partner (rule 10), or null. */
  login: { email: string; linkedAt: Date | null } | null;
  /** When the unused sign-in link stops working; null when there is none (or it has expired). */
  loginLinkExpiresAt: Date | null;
  /** Latest partner terms acceptance (lib/partner-terms.ts), or null. */
  termsAccepted: { version: string; acceptedAt: Date; emailedAt: Date | null } | null;
  /** The ending (lib/partner-ending.ts), or null while the arrangement is live. */
  ending: PartnerEndingView | null;
  /** Masked payout details the partner entered (lib/partner-payout-details.ts), or null. */
  payoutDetails: PayoutDetailsView | null;
};

export type PartnerEndingView = {
  endedAt: Date;
  endedBy: PartnerEndedBy;
  reason: string | null;
  emailedAt: Date | null;
};

const endingSelect = { endedAt: true, endedBy: true, reason: true, emailedAt: true } as const;

function endingView(row: { endedAt: Date; endedBy: string; reason: string | null; emailedAt: Date | null } | null): PartnerEndingView | null {
  if (!row) return null;
  // An unknown value can only come from a hand edit; read it as our decision rather than crash the page.
  return { ...row, endedBy: isPartnerEndedBy(row.endedBy) ? row.endedBy : "our_decision" };
}

/** Every partner with their stores, earnings and payouts, for /admin/affiliates. Read on render only. */
export async function loadAffiliateReport(now: Date = new Date()): Promise<PartnerReport[]> {
  const partners = await prisma.affiliate.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      code: true,
      name: true,
      email: true,
      phone: true,
      note: true,
      shareBps: true,
      shareMonths: true,
      stoppedAt: true,
      archivedAt: true,
      createdAt: true,
      userLinkedAt: true,
      loginTokenExp: true,
      user: { select: { email: true } },
      termsAcceptances: {
        orderBy: { acceptedAt: "desc" },
        take: 1,
        select: { version: true, acceptedAt: true, emailedAt: true },
      },
      ending: { select: endingSelect },
      payoutDetails: { select: payoutDetailsViewSelect },
      referrals: {
        orderBy: { createdAt: "desc" },
        select: {
          vendorId: true,
          shareBps: true,
          shareMonths: true,
          createdAt: true,
          vendor: { select: { name: true, slug: true } },
        },
      },
      payouts: {
        orderBy: { paidAt: "desc" },
        select: {
          id: true,
          grossPaise: true,
          tdsPaise: true,
          netPaise: true,
          method: true,
          reference: true,
          paidAt: true,
          note: true,
        },
      },
    },
  });

  const chargesByVendor = await loadChargesByVendor(partners.flatMap((p) => p.referrals.map((r) => r.vendorId)));

  return partners.map((p) => {
    const earned = partnerStores(p.referrals, chargesByVendor);
    const stores = p.referrals.map((r, i): PartnerStore => ({
      vendorId: r.vendorId,
      name: r.vendor.name,
      slug: r.vendor.slug,
      signedUpAt: r.createdAt,
      ...earned[i]!,
    }));
    const lines = stores.flatMap((s) => s.earnings?.lines ?? []);
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      email: p.email,
      phone: p.phone,
      note: p.note,
      terms: { shareBps: p.shareBps, shareMonths: p.shareMonths },
      stoppedAt: p.stoppedAt,
      archivedAt: p.archivedAt,
      createdAt: p.createdAt,
      stores,
      payingStores: stores.filter((s) => s.earnings !== null).length,
      balance: affiliateBalance(lines, p.payouts, now),
      payouts: p.payouts,
      login: p.user ? { email: p.user.email, linkedAt: p.userLinkedAt } : null,
      loginLinkExpiresAt: p.loginTokenExp && p.loginTokenExp > now ? p.loginTokenExp : null,
      termsAccepted: p.termsAcceptances[0] ?? null,
      ending: endingView(p.ending),
      payoutDetails: payoutDetailsView(p.payoutDetails),
    };
  });
}

// ─── The partner's own page (rule 10) ──────────────────────────────────

/** One store as its partner sees it: no contacts, orders, plan or amounts. */
export type PartnerDashboardStore = {
  name: string;
  signedUpAt: Date;
  status: PartnerStoreStatus;
  terms: AffiliateTerms;
  /** Null until the store's first charge. */
  firstPaidAt: Date | null;
  /** When the share ends; null with no end or before the first charge. */
  shareEndsAt: Date | null;
};

export type PartnerDashboard = {
  code: string;
  name: string;
  terms: AffiliateTerms;
  /** New sign-ups no longer count (stopped or archived). */
  linkPaused: boolean;
  stores: PartnerDashboardStore[];
  payingStores: number;
  balance: AffiliateBalance;
  payouts: Omit<PartnerPayoutRow, "id" | "note">[];
  /** The partner's latest terms acceptance (lib/partner-terms.ts), or null. */
  termsAccepted: { version: string; acceptedAt: Date; emailedAt: Date | null } | null;
  /** When and how the arrangement ended (lib/partner-ending.ts), or null while it is live. */
  ending: { endedAt: Date; endedBy: PartnerEndedBy } | null;
  /** Their own payout details, masked (lib/partner-payout-details.ts), or null. */
  payoutDetails: PayoutDetailsView | null;
};

/**
 * The partner linked to `userId`, or null when the account opens no partner
 * page. Keyed on the account only: a partner can't name another's id. Every
 * vendor field is an explicit allowlist, read for the billing state alone.
 */
export async function loadPartnerDashboard(userId: string, now: Date = new Date()): Promise<PartnerDashboard | null> {
  const p = await prisma.affiliate.findUnique({
    where: { userId },
    select: {
      code: true,
      name: true,
      shareBps: true,
      shareMonths: true,
      stoppedAt: true,
      archivedAt: true,
      referrals: {
        orderBy: { createdAt: "desc" },
        select: {
          vendorId: true,
          shareBps: true,
          shareMonths: true,
          createdAt: true,
          vendor: { select: { name: true, plan: true, planExpiresAt: true, trialEndsAt: true } },
        },
      },
      termsAcceptances: {
        orderBy: { acceptedAt: "desc" },
        take: 1,
        select: { version: true, acceptedAt: true, emailedAt: true },
      },
      ending: { select: endingSelect },
      payoutDetails: { select: payoutDetailsViewSelect },
      payouts: {
        orderBy: { paidAt: "desc" },
        select: { grossPaise: true, tdsPaise: true, netPaise: true, method: true, reference: true, paidAt: true },
      },
    },
  });
  if (!p) return null;

  const chargesByVendor = await loadChargesByVendor(p.referrals.map((r) => r.vendorId));
  const earned = partnerStores(p.referrals, chargesByVendor);
  const stores = p.referrals.map((r, i): PartnerDashboardStore => {
    const e = earned[i]!;
    return {
      name: r.vendor.name,
      signedUpAt: r.createdAt,
      status: partnerStoreStatus(billingAccess(r.vendor, now)),
      terms: e.terms,
      firstPaidAt: e.earnings?.firstChargeAt ?? null,
      shareEndsAt: e.earnings?.shareEndsAt ?? null,
    };
  });
  const lines = earned.flatMap((s) => s.earnings?.lines ?? []);
  return {
    code: p.code,
    name: p.name,
    terms: { shareBps: p.shareBps, shareMonths: p.shareMonths },
    linkPaused: p.stoppedAt !== null || p.archivedAt !== null || p.ending !== null,
    stores,
    payingStores: earned.filter((s) => s.earnings !== null).length,
    balance: affiliateBalance(lines, p.payouts, now),
    payouts: p.payouts,
    termsAccepted: p.termsAcceptances[0] ?? null,
    ending: p.ending ? { endedAt: p.ending.endedAt, endedBy: endingView(p.ending)!.endedBy } : null,
    payoutDetails: payoutDetailsView(p.payoutDetails),
  };
}
