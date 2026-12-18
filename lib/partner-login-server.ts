/**
 * A partner's login (lib/affiliate.ts rule 10): the single-use sign-in link a
 * SUPER_ADMIN makes on /admin/affiliates, and redeeming it on
 * /partner-invite/<token>. Only a SHA-256 of the token is stored, on the partner
 * row itself, so a new link replaces the old one. Unknown, used and expired links
 * are one answer. Never imported by client code.
 */
import { createHash, randomBytes } from "node:crypto";

import { Prisma } from "@prisma/client";

import { AFFILIATE_LOGIN_LINK_DAYS } from "@/lib/affiliate";
import { AffiliateError } from "@/lib/affiliate-server";
import { legalAcceptance } from "@/lib/legal-version";
import { hashPassword } from "@/lib/password";
import { prisma } from "@/lib/prisma";
import { appBaseUrl } from "@/lib/storefront-razorpay";

const DAY_MS = 24 * 60 * 60 * 1000;

type Tx = Prisma.TransactionClient;

export function hashPartnerLinkToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function partnerLinkUrl(token: string): string {
  return `${appBaseUrl()}/partner-invite/${token}`;
}

const invalid = () => new AffiliateError("invalid_or_expired", 400);
const isUniqueViolation = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

// ─── Admin ─────────────────────────────────────────────────────────────

/** A new sign-in link for a partner, voiding any earlier one. The URL is returned once and never stored. */
export async function createPartnerLoginLink(affiliateId: string, now: Date = new Date()) {
  const token = randomBytes(24).toString("base64url");
  const expiresAt = new Date(now.getTime() + AFFILIATE_LOGIN_LINK_DAYS * DAY_MS);
  const res = await prisma.affiliate.updateMany({
    where: { id: affiliateId },
    data: { loginTokenHash: hashPartnerLinkToken(token), loginTokenExp: expiresAt },
  });
  if (res.count !== 1) throw new AffiliateError("not_found", 404);
  return { url: partnerLinkUrl(token), expiresAt };
}

/** Removes the partner's login and any unused link. The account itself stays; it just stops opening /partner. */
export async function removePartnerLogin(affiliateId: string): Promise<void> {
  const partner = await prisma.affiliate.findUnique({
    where: { id: affiliateId },
    select: { userId: true, loginTokenHash: true },
  });
  if (!partner) throw new AffiliateError("not_found", 404);
  if (!partner.userId && !partner.loginTokenHash) throw new AffiliateError("no_login", 409);
  await prisma.affiliate.update({
    where: { id: affiliateId },
    data: { userId: null, userLinkedAt: null, loginTokenHash: null, loginTokenExp: null },
  });
}

// ─── Redeem ────────────────────────────────────────────────────────────

/** What the link page shows, or null when the link can't be used. */
export async function loadPartnerLoginLink(token: string, now: Date = new Date()) {
  const partner = await prisma.affiliate.findUnique({
    where: { loginTokenHash: hashPartnerLinkToken(token) },
    select: { name: true, loginTokenExp: true },
  });
  if (!partner?.loginTokenExp || partner.loginTokenExp <= now) return null;
  return { partnerName: partner.name };
}

/**
 * Burns the link and links `userId` to its partner, inside `tx`. An account
 * that already opens another partner's page is refused; the partner's earlier
 * account, if any, loses access (the userId moves).
 */
async function burnAndLink(tx: Tx, token: string, userId: string, now: Date): Promise<void> {
  const tokenHash = hashPartnerLinkToken(token);
  const partner = await tx.affiliate.findUnique({ where: { loginTokenHash: tokenHash }, select: { id: true } });
  if (!partner) throw invalid();
  const other = await tx.affiliate.findUnique({ where: { userId }, select: { id: true } });
  if (other && other.id !== partner.id) throw new AffiliateError("account_already_partner", 409);
  const burned = await tx.affiliate.updateMany({
    where: { id: partner.id, loginTokenHash: tokenHash, loginTokenExp: { gt: now } },
    data: { userId, userLinkedAt: now, loginTokenHash: null, loginTokenExp: null },
  });
  if (burned.count !== 1) throw invalid();
}

/** The signed-in account takes the link. */
export async function redeemPartnerLinkAsUser(token: string, userId: string, now: Date = new Date()): Promise<void> {
  try {
    await prisma.$transaction((tx) => burnAndLink(tx, token, userId, now));
  } catch (err) {
    if (isUniqueViolation(err)) throw new AffiliateError("account_already_partner", 409);
    throw err;
  }
}

/**
 * No account yet: create one (platform role USER, no store) with the partner's
 * own email and password, and link it. An email that already has an account
 * gets `email_in_use`: sign in with it and take the link from there.
 */
export async function redeemPartnerLinkAsNewUser(
  input: { token: string; name: string; email: string; password: string },
  now: Date = new Date(),
): Promise<{ email: string }> {
  const email = input.email.trim().toLowerCase();
  const passwordHash = await hashPassword(input.password);
  try {
    return await prisma.$transaction(async (tx) => {
      // Check the link first, so a dead link never says whether an email has an account.
      const live = await tx.affiliate.findUnique({
        where: { loginTokenHash: hashPartnerLinkToken(input.token) },
        select: { loginTokenExp: true },
      });
      if (!live?.loginTokenExp || live.loginTokenExp <= now) throw invalid();
      if (await tx.user.findUnique({ where: { email }, select: { id: true } })) {
        throw new AffiliateError("email_in_use", 409);
      }
      const user = await tx.user.create({
        // The form's two ticks (POST /api/partner-invite requires both).
        data: { email, name: input.name.trim(), passwordHash, role: "USER", ...legalAcceptance(now) },
        select: { id: true },
      });
      await burnAndLink(tx, input.token, user.id, now);
      return { email };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AffiliateError("email_in_use", 409);
    throw err;
  }
}
