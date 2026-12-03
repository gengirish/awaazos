/**
 * Database side of lib/affiliate.ts (partners). Cross-tenant by nature: every
 * caller must already be a platform SUPER_ADMIN (the admin routes and page), or
 * be the sign-up transaction. Never imported by client code.
 */
import { Prisma } from "@prisma/client";

import {
  affiliateBalance,
  decodeViaCookie,
  isSelfReferral,
  type AffiliateBalance,
  type AffiliateCreateInput,
  type AffiliatePayoutInput,
  type AffiliateTerms,
  type AffiliateUpdateInput,
} from "@/lib/affiliate";
import { prisma } from "@/lib/prisma";
import { storeEarnings, type StoreEarnings } from "@/lib/sales-earnings";
import { loadChargesByVendor } from "@/lib/sales-earnings-server";

type Tx = Prisma.TransactionClient;

export class AffiliateError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
  ) {
    super(code);
  }
}

const notFound = () => new AffiliateError("not_found", 404);

// ─── Sign-up ───────────────────────────────────────────────────────────

export type SignUpPartner = AffiliateTerms & { id: string; openedAt: number };

/**
 * Rule 2: the partner behind an `awz_via` cookie value, or null when the cookie is
 * missing, malformed or expired, the code is unknown, the partner is stopped, or
 * the person signing up is the partner. Never throws for a bad cookie.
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
    select: { id: true, email: true, phone: true, shareBps: true, shareMonths: true, stoppedAt: true },
  });
  if (!partner || partner.stoppedAt) return null;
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
  const exists = await prisma.affiliate.findUnique({ where: { id: affiliateId }, select: { id: true } });
  if (!exists) throw notFound();
  return prisma.affiliatePayout.create({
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
}

/** Removes a payout recorded by mistake. Compound where: the payout must be this partner's. */
export async function deleteAffiliatePayout(affiliateId: string, payoutId: string): Promise<void> {
  const res = await prisma.affiliatePayout.deleteMany({ where: { id: payoutId, affiliateId } });
  if (res.count === 0) throw notFound();
}

// ─── Report ────────────────────────────────────────────────────────────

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
  createdAt: Date;
  stores: PartnerStore[];
  payingStores: number;
  balance: AffiliateBalance;
  payouts: PartnerPayoutRow[];
};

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
      createdAt: true,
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
    const stores = p.referrals.map((r): PartnerStore => {
      const terms = { shareBps: r.shareBps, shareMonths: r.shareMonths };
      const earnings = storeEarnings(chargesByVendor.get(r.vendorId) ?? [], {
        shareBps: r.shareBps,
        months: r.shareMonths,
      });
      return {
        vendorId: r.vendorId,
        name: r.vendor.name,
        slug: r.vendor.slug,
        signedUpAt: r.createdAt,
        terms,
        earnings,
        earnedPaise: earnings?.lines.reduce((sum, l) => sum + l.sharePaise, 0) ?? 0,
      };
    });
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
      createdAt: p.createdAt,
      stores,
      payingStores: stores.filter((s) => s.earnings !== null).length,
      balance: affiliateBalance(lines, p.payouts, now),
      payouts: p.payouts,
    };
  });
}
