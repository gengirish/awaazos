/**
 * Merchant-verified claim of a store-builder demo store: database side. Rules
 * and constants in lib/demo-claim-verify.ts; docs in docs/INTERNAL_DEMO_STORES.md
 * ("Store-builder demo stores: claim").
 *
 * - Only a live store-builder demo store (`isDemo`, `isActive`, `demoExpiresAt` in
 *   the future) is claimable here; anything else is 404 (outreach demo stores keep
 *   their email claim link, lib/demo-store.ts).
 * - A verification belongs to one claimant and one store. Codes are stored as an
 *   HMAC-SHA256 keyed with AUTH_SECRET over store, claimant, method and code.
 * - Wrong tries are counted with a conditional increment before the compare, so
 *   parallel guesses can't exceed MAX_CODE_ATTEMPTS.
 * - Completing burns the verification (`usedAt`, conditional updateMany) in the
 *   same transaction as the transfer, so it works once.
 * - Start limits are counted from the table itself (fails closed); routes add a
 *   per-IP limiter on top.
 * - DemoAuditLog rows record the action and method only: never a phone, code or handle.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

import { Prisma } from "@prisma/client";

import { auth } from "@/lib/auth";
import {
  attemptsLeft,
  generateInstagramCode,
  generateOtp,
  isClaimableStoreBuilderDemo,
  isSendableWhatsapp,
  MAX_CODE_ATTEMPTS,
  methodAvailability,
  normaliseInstagramCode,
  normaliseOtp,
  STARTS_PER_CLAIMANT_PER_DAY,
  STARTS_PER_STORE_PER_HOUR,
  ttlFor,
  VERIFIED_CLAIM_WINDOW_MS,
  verificationState,
  type ClaimMethod,
  type MethodAvailability,
  type VerificationState,
} from "@/lib/demo-claim-verify";
import { claimOtpSender, ourInstagramHandle, type ClaimOtpSender } from "@/lib/demo-claim-sender";
import { claimVerifiedDemoStore, DemoStoreError } from "@/lib/demo-store";
import { lastFourDigits } from "@/lib/phone";
import { prisma } from "@/lib/prisma";
import { isSessionStale } from "@/lib/session-freshness";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// ─── Session ────────────────────────────────────────────────────────

export type Claimant = { id: string; email: string; name: string | null };

/** The signed-in claimant, or null (routes answer 401). Any platform role may claim. */
export async function currentClaimant(): Promise<Claimant | null> {
  const session = await auth();
  const id = session?.user?.id;
  if (!id) return null;
  const user = await prisma.user.findUnique({
    where: { id },
    select: { id: true, email: true, name: true, passwordChangedAt: true },
  });
  if (!user || isSessionStale(user.passwordChangedAt, session.user.tokenIssuedAt)) return null;
  return { id: user.id, email: user.email, name: user.name };
}

// ─── Hashing ────────────────────────────────────────────────────────

function secret(): string {
  const s = process.env.AUTH_SECRET ?? "";
  if (s.length < 16) throw new DemoStoreError(503, "not_configured");
  return s;
}

export function hashClaimCode(t: { vendorId: string; claimantUserId: string; method: ClaimMethod; code: string }): string {
  return createHmac("sha256", secret())
    .update(`demo-claim:${t.method}:${t.vendorId}:${t.claimantUserId}:${t.code}`)
    .digest("hex");
}

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

// ─── Store ──────────────────────────────────────────────────────────

const STORE_SELECT = {
  id: true,
  slug: true,
  name: true,
  isDemo: true,
  isActive: true,
  demoExpiresAt: true,
  demoExternalRef: true,
  settings: { select: { whatsappNumber: true, instagramHandle: true } },
} satisfies Prisma.VendorSelect;

type ClaimableStore = Prisma.VendorGetPayload<{ select: typeof STORE_SELECT }>;

async function loadClaimableStore(slug: string, now: Date): Promise<ClaimableStore> {
  const v = await prisma.vendor.findUnique({ where: { slug }, select: STORE_SELECT });
  if (!v || !isClaimableStoreBuilderDemo(v, now)) throw new DemoStoreError(404, "not_found");
  return v;
}

function methodsFor(v: ClaimableStore, sender: ClaimOtpSender): MethodAvailability[] {
  return methodAvailability(
    { whatsappNumber: v.settings?.whatsappNumber ?? null, instagramHandle: v.settings?.instagramHandle ?? null },
    { otpSenderAvailable: sender.available, ourInstagramHandle: ourInstagramHandle() },
  );
}

async function audit(
  db: Prisma.TransactionClient | typeof prisma,
  action: string,
  v: { id: string; demoExternalRef: string | null },
  actor: string,
  method: ClaimMethod,
) {
  await db.demoAuditLog.create({
    data: { action, externalRef: v.demoExternalRef ?? "", vendorId: v.id, actor, payload: { method } },
  });
}

// ─── Status (claim page) ────────────────────────────────────────────

export type ClaimStatus = {
  storeName: string;
  slug: string;
  expiresAt: string;
  methods: MethodAvailability[];
  /** Where the claimant could send the Instagram DM. */
  ourInstagram: string | null;
  storeInstagram: string | null;
  /** The claimant's latest verification for this store, if any. */
  verification: null | {
    id: string;
    method: ClaimMethod;
    state: VerificationState;
    attemptsLeft: number;
    targetLast4: string | null;
    expiresAt: string;
  };
};

export async function getClaimStatus(
  slug: string,
  claimant: Claimant,
  opts: { now?: Date; sender?: ClaimOtpSender } = {},
): Promise<ClaimStatus> {
  const now = opts.now ?? new Date();
  const v = await loadClaimableStore(slug, now);
  const latest = await prisma.demoClaimVerification.findFirst({
    where: { vendorId: v.id, claimantUserId: claimant.id },
    orderBy: { createdAt: "desc" },
    select: { id: true, method: true, attempts: true, expiresAt: true, verifiedAt: true, usedAt: true, targetLast4: true },
  });
  return {
    storeName: v.name,
    slug: v.slug,
    expiresAt: v.demoExpiresAt!.toISOString(),
    methods: methodsFor(v, opts.sender ?? claimOtpSender()),
    ourInstagram: ourInstagramHandle(),
    storeInstagram: v.settings?.instagramHandle ?? null,
    verification: latest
      ? {
          id: latest.id,
          method: latest.method as ClaimMethod,
          state: verificationState(latest, now),
          attemptsLeft: attemptsLeft(latest),
          targetLast4: latest.targetLast4,
          expiresAt: latest.expiresAt.toISOString(),
        }
      : null,
  };
}

// ─── Start ──────────────────────────────────────────────────────────

export type StartResult = {
  verificationId: string;
  method: ClaimMethod;
  expiresAt: string;
  /** whatsapp_otp: last 4 digits of the number the code went to. */
  targetLast4: string | null;
  /** instagram_code only: the code to DM. Shown once; never stored in clear. */
  instagramCode: string | null;
};

export async function startClaimVerification(input: {
  slug: string;
  claimant: Claimant;
  method: ClaimMethod;
  sender?: ClaimOtpSender;
  now?: Date;
}): Promise<StartResult> {
  const now = input.now ?? new Date();
  const sender = input.sender ?? claimOtpSender();
  const v = await loadClaimableStore(input.slug, now);
  const method = input.method;
  const availability = methodsFor(v, sender).find((m) => m.method === method);
  if (!availability?.available) throw new DemoStoreError(409, "method_unavailable", availability?.reason ?? undefined);
  if (isInternalDemoOwner(input.claimant)) throw new DemoStoreError(409, "not_allowed");

  const [perStore, perClaimant] = await Promise.all([
    prisma.demoClaimVerification.count({ where: { vendorId: v.id, createdAt: { gt: new Date(now.getTime() - HOUR_MS) } } }),
    prisma.demoClaimVerification.count({
      where: { claimantUserId: input.claimant.id, createdAt: { gt: new Date(now.getTime() - DAY_MS) } },
    }),
  ]);
  if (perStore >= STARTS_PER_STORE_PER_HOUR || perClaimant >= STARTS_PER_CLAIMANT_PER_DAY) {
    throw new DemoStoreError(429, "rate_limited");
  }

  const whatsapp = v.settings?.whatsappNumber ?? null;
  if (method === "whatsapp_otp" && !isSendableWhatsapp(whatsapp)) throw new DemoStoreError(409, "method_unavailable");
  const code = method === "whatsapp_otp" ? generateOtp() : generateInstagramCode();
  const expiresAt = new Date(now.getTime() + ttlFor(method));
  const targetLast4 = method === "whatsapp_otp" ? lastFourDigits(whatsapp!) : null;

  const row = await prisma.$transaction(async (tx) => {
    // A new code voids this claimant's earlier unfinished ones for this store.
    await tx.demoClaimVerification.updateMany({
      where: { vendorId: v.id, claimantUserId: input.claimant.id, verifiedAt: null, usedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now },
    });
    const created = await tx.demoClaimVerification.create({
      data: {
        vendorId: v.id,
        claimantUserId: input.claimant.id,
        method,
        codeHash: hashClaimCode({ vendorId: v.id, claimantUserId: input.claimant.id, method, code }),
        targetLast4,
        expiresAt,
        createdAt: now,
      },
      select: { id: true },
    });
    await audit(tx, "claim_verify_started", v, `claim:${input.claimant.id}`, method);
    return created;
  });

  if (method === "whatsapp_otp") {
    const sent = await sender.send(whatsapp!, code).catch(() => ({ ok: false }));
    if (!sent.ok) {
      await prisma.demoClaimVerification.updateMany({ where: { id: row.id }, data: { expiresAt: now } });
      throw new DemoStoreError(502, "send_failed");
    }
  }

  return {
    verificationId: row.id,
    method,
    expiresAt: expiresAt.toISOString(),
    targetLast4,
    instagramCode: method === "instagram_code" ? code : null,
  };
}

function isInternalDemoOwner(c: Claimant): boolean {
  const demo = (process.env.DEMO_OWNER_EMAIL ?? "").trim().toLowerCase();
  return demo !== "" && c.email.toLowerCase() === demo;
}

// ─── Check a code ───────────────────────────────────────────────────

/**
 * One try at a pending verification: counts the attempt first (conditional, so
 * it never passes MAX_CODE_ATTEMPTS), then compares, then marks it verified.
 */
async function tryCode(
  row: { id: string; vendorId: string; claimantUserId: string; method: ClaimMethod; codeHash: string },
  code: string | null,
  verifiedBy: string,
  now: Date,
): Promise<{ ok: true } | { ok: false; attemptsLeft: number }> {
  const counted = await prisma.demoClaimVerification.updateMany({
    where: { id: row.id, verifiedAt: null, usedAt: null, expiresAt: { gt: now }, attempts: { lt: MAX_CODE_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count !== 1) throw new DemoStoreError(410, "expired_or_locked");
  const matches =
    code !== null &&
    sameHash(
      hashClaimCode({ vendorId: row.vendorId, claimantUserId: row.claimantUserId, method: row.method, code }),
      row.codeHash,
    );
  const fresh = await prisma.demoClaimVerification.findUniqueOrThrow({ where: { id: row.id }, select: { attempts: true } });
  if (!matches) return { ok: false, attemptsLeft: attemptsLeft(fresh) };
  const marked = await prisma.demoClaimVerification.updateMany({
    where: { id: row.id, verifiedAt: null, usedAt: null },
    data: { verifiedAt: now, verifiedBy },
  });
  if (marked.count !== 1) throw new DemoStoreError(410, "expired_or_locked");
  return { ok: true };
}

export async function checkClaimOtp(input: {
  slug: string;
  claimant: Claimant;
  code: string;
  now?: Date;
}): Promise<{ verified: true }> {
  const now = input.now ?? new Date();
  const v = await loadClaimableStore(input.slug, now);
  const row = await prisma.demoClaimVerification.findFirst({
    where: { vendorId: v.id, claimantUserId: input.claimant.id, method: "whatsapp_otp", verifiedAt: null, usedAt: null },
    orderBy: { createdAt: "desc" },
    select: { id: true, vendorId: true, claimantUserId: true, codeHash: true, attempts: true, expiresAt: true, verifiedAt: true, usedAt: true },
  });
  if (!row) throw new DemoStoreError(404, "no_pending_code");
  const state = verificationState(row, now);
  if (state !== "pending") throw new DemoStoreError(410, state === "locked" ? "locked" : "expired");

  const result = await tryCode({ ...row, method: "whatsapp_otp" }, normaliseOtp(input.code), "otp", now);
  if (!result.ok) {
    if (result.attemptsLeft === 0) {
      await audit(prisma, "claim_verify_locked", v, `claim:${input.claimant.id}`, "whatsapp_otp");
      throw new DemoStoreError(410, "locked");
    }
    throw new DemoStoreError(400, "wrong_code", `That code is not right. ${result.attemptsLeft} tries left.`);
  }
  await audit(prisma, "claim_verified", v, `claim:${input.claimant.id}`, "whatsapp_otp");
  return { verified: true };
}

// ─── Admin: Instagram ───────────────────────────────────────────────

export type PendingInstagramClaim = {
  id: string;
  storeName: string;
  slug: string;
  storeInstagram: string | null;
  requestedAt: string;
  expiresAt: string;
  attemptsLeft: number;
};

/** Instagram verifications waiting for an admin, newest first, on stores that are still claimable. */
export async function listPendingInstagramClaims(now: Date = new Date()): Promise<PendingInstagramClaim[]> {
  const rows = await prisma.demoClaimVerification.findMany({
    where: {
      method: "instagram_code",
      verifiedAt: null,
      usedAt: null,
      expiresAt: { gt: now },
      attempts: { lt: MAX_CODE_ATTEMPTS },
      vendor: { isDemo: true, isActive: true, demoExpiresAt: { gt: now } },
    },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true,
      attempts: true,
      createdAt: true,
      expiresAt: true,
      vendor: { select: { name: true, slug: true, settings: { select: { instagramHandle: true } } } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    storeName: r.vendor.name,
    slug: r.vendor.slug,
    storeInstagram: r.vendor.settings?.instagramHandle ?? null,
    requestedAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    attemptsLeft: attemptsLeft(r),
  }));
}

/**
 * An ADMIN received the DM from the store's Instagram account and enters the code
 * it carried. It must match this pending verification; wrong entries count toward
 * the same MAX_CODE_ATTEMPTS.
 */
export async function adminConfirmInstagramClaim(input: {
  verificationId: string;
  code: string;
  adminId: string;
  now?: Date;
}): Promise<{ verified: true }> {
  const now = input.now ?? new Date();
  const row = await prisma.demoClaimVerification.findUnique({
    where: { id: input.verificationId },
    select: {
      id: true,
      vendorId: true,
      claimantUserId: true,
      method: true,
      codeHash: true,
      attempts: true,
      expiresAt: true,
      verifiedAt: true,
      usedAt: true,
      vendor: { select: { id: true, isDemo: true, isActive: true, demoExpiresAt: true, demoExternalRef: true } },
    },
  });
  if (!row || row.method !== "instagram_code" || !isClaimableStoreBuilderDemo(row.vendor, now)) {
    throw new DemoStoreError(404, "not_found");
  }
  const state = verificationState(row, now);
  if (state !== "pending") throw new DemoStoreError(410, state === "locked" ? "locked" : "expired");

  const result = await tryCode({ ...row, method: "instagram_code" }, normaliseInstagramCode(input.code), `admin:${input.adminId}`, now);
  if (!result.ok) {
    throw new DemoStoreError(400, "wrong_code", `That code doesn’t match this request. ${result.attemptsLeft} tries left.`);
  }
  await audit(prisma, "claim_verified", row.vendor, `admin:${input.adminId}`, "instagram_code");
  return { verified: true };
}

// ─── Complete ───────────────────────────────────────────────────────

/**
 * The verified claimant takes the store: verification burned, then
 * `claimVerifiedDemoStore` (lib/demo-store.ts) in the same transaction.
 */
export async function completeVerifiedClaim(input: {
  slug: string;
  claimant: Claimant;
  now?: Date;
}): Promise<{ slug: string }> {
  const now = input.now ?? new Date();
  const v = await loadClaimableStore(input.slug, now);
  if (isInternalDemoOwner(input.claimant)) throw new DemoStoreError(409, "not_allowed");
  const verifiedSince = new Date(now.getTime() - VERIFIED_CLAIM_WINDOW_MS);
  const row = await prisma.demoClaimVerification.findFirst({
    where: { vendorId: v.id, claimantUserId: input.claimant.id, usedAt: null, verifiedAt: { gt: verifiedSince } },
    orderBy: { verifiedAt: "desc" },
    select: { id: true, method: true },
  });
  if (!row) throw new DemoStoreError(403, "not_verified");
  const name = input.claimant.name?.trim() || input.claimant.email.split("@")[0]!;

  const slug = await prisma.$transaction(
    async (tx) => {
      const burned = await tx.demoClaimVerification.updateMany({
        where: {
          id: row.id,
          vendorId: v.id,
          claimantUserId: input.claimant.id,
          usedAt: null,
          verifiedAt: { gt: verifiedSince },
          vendor: { isDemo: true, isActive: true, demoExpiresAt: { gt: now } },
        },
        data: { usedAt: now },
      });
      if (burned.count !== 1) throw new DemoStoreError(409, "not_verified");
      // Nobody else's code for this store can finish now.
      await tx.demoClaimVerification.updateMany({
        where: { vendorId: v.id, usedAt: null, id: { not: row.id } },
        data: { usedAt: now },
      });
      return claimVerifiedDemoStore(tx, {
        vendorId: v.id,
        userId: input.claimant.id,
        name,
        email: input.claimant.email,
        actor: `claim:${input.claimant.id}`,
        now,
      });
    },
    { timeout: 20_000 },
  );
  return { slug };
}
