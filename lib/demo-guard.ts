import { NextResponse } from "next/server";

/**
 * Demo stores (`Vendor.isDemo`) can never take a real order or charge anyone.
 *
 * The rule is enforced on the server, at every entry point that would start a
 * new order or sale, take or record a payment, or connect a way to be paid:
 * storefront and menu orders, Razorpay storefront payments, payment proof and
 * UTR claims, counter sales, Razorpay keys / OAuth, the UPI id and UPI QR.
 * Sample orders seeded by lib/demo-store.ts are written straight through
 * Prisma and never pass these routes, and finishing an existing order (board
 * status changes, undo, export) stays open. Claiming a store clears `isDemo`,
 * which lifts the guard; it never turns payments on by itself.
 *
 * `demoExpiresAt` (store-builder demo stores): once it has passed, the store is
 * treated as gone on every public surface, exactly like an unpublished store
 * (404). Computed on every read; nothing is written when the date passes.
 */

export const DEMO_STORE_ERROR = "demo_store";
export const DEMO_STORE_MESSAGE =
  "This is a demo store. It can't take orders or payments until the owner claims it and connects their own payments.";

type DemoFlags = { isDemo: boolean; demoExpiresAt?: Date | null };

export class DemoStoreError extends Error {
  readonly status = 403;
  constructor() {
    super(DEMO_STORE_ERROR);
    this.name = "DemoStoreError";
  }
}

/** True when this demo store's expiry has passed. A claimed store never expires. */
export function isDemoExpired(v: DemoFlags, now: Date = new Date()): boolean {
  return v.isDemo && v.demoExpiresAt != null && v.demoExpiresAt.getTime() <= now.getTime();
}

/** Throws `DemoStoreError` for a demo store. */
export function assertDemoCanTransact(v: { isDemo: boolean }): void {
  if (v.isDemo) throw new DemoStoreError();
}

/** The 403 every guarded route returns for a demo store. */
export function demoStoreResponse(): NextResponse {
  return NextResponse.json({ error: DEMO_STORE_ERROR, message: DEMO_STORE_MESSAGE }, { status: 403 });
}

/**
 * Prisma `where` fragment for a Vendor that is not an expired demo store. Spread
 * it into every public vendor lookup next to `publishStorefront: true`, so an
 * expired store resolves to nothing and the page / route 404s. A non-demo
 * store always has `demoExpiresAt` null (claim clears it).
 */
export function notExpiredDemoWhere(now: Date = new Date()) {
  return { OR: [{ demoExpiresAt: null }, { demoExpiresAt: { gt: now } }] };
}
