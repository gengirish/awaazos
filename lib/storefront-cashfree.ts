/**
 * Storefront online payments through the VENDOR's own Cashfree account, linked
 * with "Connect Cashfree" (lib/cashfree-oauth.ts). The twin of
 * lib/storefront-razorpay.ts; read that file's header first.
 *
 * Server-only. Every Payment Gateway call authenticates as the vendor with her
 * OAuth access token (`Authorization: Bearer`), so money settles straight into
 * her Cashfree balance. The platform never collects on a vendor's behalf (that
 * would make AwaazDo an RBI payment aggregator).
 *
 * Money: Cashfree's `order_amount` / `refund_amount` are decimal rupees. They are
 * made with `paiseToRupees` and read back with `rupeesToPaise` (lib/currency.ts,
 * which throws on sub-paise amounts), never `toFixed` or `parseFloat`.
 *
 * Proof of payment is always Cashfree's own record read back as the vendor
 * (`fetchCashfreeOrder`: status PAID for the order's own amount), never the
 * browser's word or a webhook body on its own.
 *
 * Never log: tokens, signatures, the webhook key, or any customer data. The
 * buyer's phone goes to Cashfree (it is a required order field) and nowhere else.
 */

import crypto from "node:crypto";

import {
  type CashfreeMode,
  type CashfreeTokens,
  cashfreeConfig,
  pgBase,
  refreshCashfreeTokens,
  revokeCashfreeMerchant,
} from "@/lib/cashfree-oauth";
import { paiseToRupees, rupeesToPaise } from "@/lib/currency";
import type { RefundFailure } from "@/lib/payment-issue";
import { prisma } from "@/lib/prisma";
import { decryptSecret, encryptSecret } from "@/lib/secret-box";
import { withTimeout } from "@/lib/with-timeout";

/** Cashfree PG API version sent on every Payment Gateway call. */
export const CASHFREE_PG_API_VERSION = "2025-01-01";
const TIMEOUT_MS = 8_000;

/** AAD contexts: bind each ciphertext to its vendor and column. */
export function cashfreeAccessTokenAad(vendorId: string): string {
  return `cashfree:oauth_access:${vendorId}`;
}
export function cashfreeRefreshTokenAad(vendorId: string): string {
  return `cashfree:oauth_refresh:${vendorId}`;
}

// ─── Stored connection ──────────────────────────────────────────────

export type CashfreeFields = {
  cashfreeMerchantId: string | null;
  cashfreeAccessTokenEnc: string | null;
  cashfreeRefreshTokenEnc: string | null;
  cashfreeTokenExpiresAt: Date | null;
  cashfreeRefreshExpiresAt: Date | null;
  cashfreeMode: string | null;
};

/** Prisma `select` for everything the availability checks read. Tokens stay encrypted. */
export const CASHFREE_CRED_SELECT = {
  cashfreeMerchantId: true,
  cashfreeAccessTokenEnc: true,
  cashfreeRefreshTokenEnc: true,
  cashfreeTokenExpiresAt: true,
  cashfreeRefreshExpiresAt: true,
  cashfreeMode: true,
} as const;

/** `data` that removes a Connect Cashfree connection. */
export const CLEARED_CASHFREE_COLUMNS = {
  cashfreeMerchantId: null,
  cashfreeAccessTokenEnc: null,
  cashfreeRefreshTokenEnc: null,
  cashfreeTokenExpiresAt: null,
  cashfreeRefreshExpiresAt: null,
  cashfreeMode: null,
};

/** A connection is saved, whether or not its refresh token is still alive. */
export function hasCashfreeConnection(s: Partial<CashfreeFields> | null | undefined): boolean {
  return Boolean(s?.cashfreeMerchantId && s.cashfreeAccessTokenEnc && s.cashfreeRefreshTokenEnc);
}

/** Connected and the refresh token hasn't run out (past it the seller must reconnect). */
export function hasLiveCashfreeConnection(s: Partial<CashfreeFields> | null | undefined, now: Date = new Date()): boolean {
  return hasCashfreeConnection(s) && Boolean(s?.cashfreeRefreshExpiresAt && s.cashfreeRefreshExpiresAt > now);
}

/**
 * A connection this deploy can use: live, made in the mode the partner app runs in
 * now (a sandbox link can't take production payments), and the app is configured
 * (renewing the 24-hour token needs it).
 */
export function cashfreeConnectionUsable(s: Partial<CashfreeFields> | null | undefined, now: Date = new Date()): boolean {
  const cfg = cashfreeConfig();
  return Boolean(cfg && hasLiveCashfreeConnection(s, now) && s?.cashfreeMode === cfg.mode);
}

export function cashfreeColumnsFromTokens(vendorId: string, t: CashfreeTokens, mode: CashfreeMode) {
  return {
    cashfreeMerchantId: t.merchantId,
    cashfreeAccessTokenEnc: encryptSecret(t.accessToken, cashfreeAccessTokenAad(vendorId)),
    cashfreeRefreshTokenEnc: encryptSecret(t.refreshToken, cashfreeRefreshTokenAad(vendorId)),
    cashfreeTokenExpiresAt: t.accessExpiresAt,
    cashfreeRefreshExpiresAt: t.refreshExpiresAt,
    cashfreeMode: mode,
  };
}

/** Renew the access token once it has less than this left (it only lives 24 h). */
const ACCESS_REFRESH_WINDOW_MS = 60 * 60 * 1000;

export function cashfreeTokenNeedsRefresh(expiresAt: Date | null, now: Date = new Date()): boolean {
  return !expiresAt || expiresAt.getTime() - now.getTime() < ACCESS_REFRESH_WINDOW_MS;
}

export type CashfreeCreds = { accessToken: string; merchantId: string; mode: CashfreeMode };

function logCredsUnreadable(vendorId: string, err: unknown) {
  console.warn(
    JSON.stringify({ event: "storefront_cashfree_creds_unreadable", vendorId, error: err instanceof Error ? err.name : "unknown" }),
  );
}

/**
 * The vendor's Cashfree credentials, or null when not connected, undecryptable,
 * linked in another mode, or the token can't be renewed: callers treat all of
 * these as "online payment unavailable".
 *
 * An access token near expiry is renewed HERE, when a buyer pays or a seller
 * refunds. No timer: a store nobody pays online for 90 days just reconnects.
 */
export async function getVendorCashfreeCreds(vendorId: string, now: Date = new Date()): Promise<CashfreeCreds | null> {
  const s = await prisma.vendorSettings.findUnique({ where: { vendorId }, select: CASHFREE_CRED_SELECT });
  if (!s || !cashfreeConnectionUsable(s, now)) return null;
  const mode = s.cashfreeMode as CashfreeMode;
  let accessToken: string | null = null;
  try {
    accessToken = decryptSecret(s.cashfreeAccessTokenEnc!, cashfreeAccessTokenAad(vendorId));
  } catch (err) {
    logCredsUnreadable(vendorId, err);
  }
  if (accessToken && !cashfreeTokenNeedsRefresh(s.cashfreeTokenExpiresAt, now)) {
    return { accessToken, merchantId: s.cashfreeMerchantId!, mode };
  }
  const refreshed = await refreshVendorCashfreeTokens(vendorId, now);
  if (refreshed) return refreshed;
  // Renewal failed: the old token still works until it actually expires.
  if (accessToken && s.cashfreeTokenExpiresAt && s.cashfreeTokenExpiresAt > now) {
    return { accessToken, merchantId: s.cashfreeMerchantId!, mode };
  }
  return null;
}

/**
 * Renew the vendor's token pair. Cashfree ROTATES refresh tokens (the old one dies
 * at once), so two buyers paying together must not both refresh: the row is
 * locked, re-read, and refreshed only if nobody beat us to it.
 */
async function refreshVendorCashfreeTokens(vendorId: string, now: Date): Promise<CashfreeCreds | null> {
  const cfg = cashfreeConfig();
  if (!cfg) return null;
  try {
    return await prisma.$transaction(
      async (tx): Promise<CashfreeCreds | null> => {
        await tx.$queryRaw`SELECT 1 FROM "vendor_settings" WHERE "vendorId" = ${vendorId} FOR UPDATE`;
        const s = await tx.vendorSettings.findUnique({ where: { vendorId }, select: CASHFREE_CRED_SELECT });
        if (!s || !cashfreeConnectionUsable(s, now)) return null;
        if (!cashfreeTokenNeedsRefresh(s.cashfreeTokenExpiresAt, now)) {
          // Another request renewed it while we waited for the lock.
          return {
            accessToken: decryptSecret(s.cashfreeAccessTokenEnc!, cashfreeAccessTokenAad(vendorId)),
            merchantId: s.cashfreeMerchantId!,
            mode: cfg.mode,
          };
        }
        const tokens = await refreshCashfreeTokens(
          cfg,
          decryptSecret(s.cashfreeRefreshTokenEnc!, cashfreeRefreshTokenAad(vendorId)),
        );
        if (tokens.merchantId !== s.cashfreeMerchantId) return null;
        await tx.vendorSettings.update({ where: { vendorId }, data: cashfreeColumnsFromTokens(vendorId, tokens, cfg.mode) });
        console.info(JSON.stringify({ event: "storefront_cashfree_token_refreshed", vendorId }));
        return { accessToken: tokens.accessToken, merchantId: tokens.merchantId, mode: cfg.mode };
      },
      // The Cashfree call runs inside the lock; leave room past its own 8 s cap.
      { timeout: 20_000, maxWait: 10_000 },
    );
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: "storefront_cashfree_token_refresh_failed",
        vendorId,
        error: err instanceof Error ? err.name : "unknown",
        status: (err as { status?: unknown } | null)?.status ?? null,
      }),
    );
    return null;
  }
}

/** Ask Cashfree to drop our link to the vendor's account. Best effort; the caller clears the columns. */
export async function revokeVendorCashfree(vendorId: string): Promise<void> {
  const cfg = cashfreeConfig();
  if (!cfg) return;
  const s = await prisma.vendorSettings.findUnique({ where: { vendorId }, select: { cashfreeMerchantId: true } });
  if (s?.cashfreeMerchantId) await revokeCashfreeMerchant(cfg, s.cashfreeMerchantId);
}

// ─── Ids and amounts ────────────────────────────────────────────────

/** Our order id for one payment attempt: random, `[A-Za-z0-9_-]`, within Cashfree's 3–45. */
export function newCashfreeOrderId(): string {
  return `awz_${crypto.randomBytes(18).toString("base64url")}`;
}

export const CASHFREE_ORDER_ID_RE = /^awz_[A-Za-z0-9_-]{20,40}$/;

/** `customer_id` must be alphanumeric: an opaque hash of the order, never the phone. */
export function cashfreeCustomerId(transactionId: string): string {
  return `c${crypto.createHash("sha256").update(`awz-cf-customer:${transactionId}`, "utf8").digest("hex").slice(0, 32)}`;
}

/** The 10-digit national number Cashfree takes, from our E.164; null if it isn't an Indian mobile. */
export function cashfreeCustomerPhone(e164: string | null | undefined): string | null {
  const m = /^\+91([6-9]\d{9})$/.exec(e164 ?? "");
  return m ? m[1]! : null;
}

/** One refund id per order and payment (alphanumeric, ≤ 40): a retry re-sends the same one. */
export function cashfreeRefundId(transactionId: string, paymentKey: string): string {
  return `rf${crypto.createHash("sha256").update(`awz-cf-refund:${transactionId}:${paymentKey}`, "utf8").digest("hex").slice(0, 32)}`;
}

/** A stable UUID for `x-idempotency-key`, from the refund id. */
function idempotencyUuid(seed: string): string {
  const h = crypto.createHash("sha256").update(seed, "utf8").digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Cashfree's decimal-rupee amount → paise, or null when it isn't a whole number of paise. */
export function cashfreeAmountToPaise(amount: unknown): number | null {
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) return null;
  try {
    return rupeesToPaise(amount);
  } catch {
    return null;
  }
}

// ─── HTTP ───────────────────────────────────────────────────────────

export class CashfreeApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly op: string,
    /** Cashfree's `code` (e.g. "request_failed"), never its message: that can echo request fields. */
    public readonly code: string | null = null,
  ) {
    super(`Cashfree ${op} failed with HTTP ${status}`);
    this.name = "CashfreeApiError";
  }
}

type PgResponse = { status: number; json: unknown };

async function pgRequest(
  creds: CashfreeCreds,
  path: string,
  op: string,
  init: { method: "GET" | "POST"; body?: unknown; idempotencyKey?: string },
): Promise<PgResponse> {
  const controller = new AbortController();
  const run = async () => {
    const res = await fetch(`${pgBase(creds.mode)}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
        "x-api-version": CASHFREE_PG_API_VERSION,
        Accept: "application/json",
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(init.idempotencyKey ? { "x-idempotency-key": init.idempotencyKey } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
      cache: "no-store",
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as unknown };
  };
  try {
    return await withTimeout(run(), TIMEOUT_MS, `cashfree.${op}`);
  } finally {
    controller.abort();
  }
}

function errorCode(json: unknown): string | null {
  const c = (json as { code?: unknown } | null)?.code;
  return typeof c === "string" && /^[a-z_]{1,64}$/.test(c) ? c : null;
}

function errorMessage(json: unknown): string {
  // Read only to classify, never kept or logged.
  const m = (json as { message?: unknown } | null)?.message;
  return typeof m === "string" ? m.toLowerCase() : "";
}

async function pgJson(creds: CashfreeCreds, path: string, op: string, init: Parameters<typeof pgRequest>[3]): Promise<unknown> {
  const res = await pgRequest(creds, path, op, init);
  if (res.status < 200 || res.status >= 300) throw new CashfreeApiError(res.status, op, errorCode(res.json));
  return res.json;
}

/**
 * Whether a refusal to create an order means "the seller has something to fix":
 * `auth` (the link was revoked) or `account` (not activated / KYC pending). Null
 * for our side or transient. A 400 is usually a field we sent, so it never counts:
 * the buyer gets "try again" and the log says which call failed.
 */
export function classifyCashfreeRefusal(e: unknown): "auth" | "account" | null {
  if (!(e instanceof CashfreeApiError)) return null;
  if (e.status === 401) return "auth";
  if (e.status === 403) return "account";
  return null;
}

export type CashfreeOrder = {
  orderId: string;
  status: "ACTIVE" | "PAID" | "EXPIRED" | "TERMINATED" | "TERMINATION_REQUESTED" | string;
  amountPaise: number | null;
  currency: string;
  paymentSessionId: string | null;
};

function parseOrder(json: unknown): CashfreeOrder {
  const o = (json ?? {}) as Record<string, unknown>;
  if (typeof o.order_id !== "string") throw new CashfreeApiError(502, "order.parse");
  return {
    orderId: o.order_id,
    status: typeof o.order_status === "string" ? o.order_status : "ACTIVE",
    amountPaise: cashfreeAmountToPaise(o.order_amount),
    currency: typeof o.order_currency === "string" ? o.order_currency : "INR",
    paymentSessionId: typeof o.payment_session_id === "string" ? o.payment_session_id : null,
  };
}

/** POST /orders as the vendor, for exactly `amountPaise`. */
export async function createCashfreeOrder(args: {
  creds: CashfreeCreds;
  orderId: string;
  amountPaise: number;
  customerId: string;
  customerPhone: string;
  returnUrl: string;
  note: string;
  transactionId: string;
}): Promise<CashfreeOrder> {
  if (!Number.isInteger(args.amountPaise) || args.amountPaise < 100) {
    // Cashfree's minimum is ₹1.
    throw new CashfreeApiError(400, "orders.create.amount");
  }
  const body = {
    order_id: args.orderId,
    order_amount: paiseToRupees(args.amountPaise),
    order_currency: "INR",
    customer_details: { customer_id: args.customerId, customer_phone: args.customerPhone },
    order_meta: { return_url: args.returnUrl },
    // Letters, numbers, spaces and a few marks only (Cashfree's rule for order_note).
    order_note: args.note.replace(/[^A-Za-z0-9 ,.:!?\-_*]/g, " ").slice(0, 250),
    order_tags: { transactionId: args.transactionId },
  };
  const order = parseOrder(await pgJson(args.creds, "/orders", "orders.create", { method: "POST", body }));
  if (order.orderId !== args.orderId || order.amountPaise !== args.amountPaise || !order.paymentSessionId) {
    throw new CashfreeApiError(502, "orders.create.parse");
  }
  return order;
}

/** GET /orders/:id as the vendor. */
export async function fetchCashfreeOrder(creds: CashfreeCreds, orderId: string): Promise<CashfreeOrder> {
  if (!CASHFREE_ORDER_ID_RE.test(orderId)) throw new CashfreeApiError(400, "orders.fetch.id");
  return parseOrder(await pgJson(creds, `/orders/${orderId}`, "orders.fetch", { method: "GET" }));
}

/** The order's successful payment (Cashfree allows one per order), or null. */
export async function fetchCashfreeSuccessfulPayment(
  creds: CashfreeCreds,
  orderId: string,
): Promise<{ cfPaymentId: string; amountPaise: number | null } | null> {
  if (!CASHFREE_ORDER_ID_RE.test(orderId)) throw new CashfreeApiError(400, "payments.list.id");
  const json = await pgJson(creds, `/orders/${orderId}/payments`, "payments.list", { method: "GET" });
  if (!Array.isArray(json)) return null;
  for (const p of json as Array<Record<string, unknown>>) {
    if (p?.payment_status !== "SUCCESS") continue;
    const id = typeof p.cf_payment_id === "string" || typeof p.cf_payment_id === "number" ? String(p.cf_payment_id) : null;
    if (id && /^[0-9A-Za-z_-]{1,64}$/.test(id)) return { cfPaymentId: id, amountPaise: cashfreeAmountToPaise(p.payment_amount) };
  }
  return null;
}

/**
 * The order's verified payment: Cashfree says PAID, for exactly `expectedPaise`, in
 * INR. This is the only proof the verify route and the webhook accept.
 */
export async function confirmCashfreePayment(
  creds: CashfreeCreds,
  orderId: string,
  expectedPaise: number,
): Promise<{ paid: true; cfPaymentId: string | null } | { paid: false; reason: "not_paid" | "mismatch" }> {
  const order = await fetchCashfreeOrder(creds, orderId);
  if (order.status !== "PAID") return { paid: false, reason: "not_paid" };
  if (order.amountPaise !== expectedPaise || order.currency !== "INR") return { paid: false, reason: "mismatch" };
  // The payment id is for the board and refunds; an order can be PAID without our seeing it yet.
  const payment = await fetchCashfreeSuccessfulPayment(creds, orderId).catch(() => null);
  return { paid: true, cfPaymentId: payment?.cfPaymentId ?? null };
}

// ─── Refunds ────────────────────────────────────────────────────────

export class CashfreeRefundError extends Error {
  constructor(public readonly reason: RefundFailure) {
    super(`Cashfree refund failed: ${reason}`);
    this.name = "CashfreeRefundError";
  }
}

type RefundRow = { refundId: string; amountPaise: number; status: string };

const DEAD_REFUND = new Set(["CANCELLED", "REJECTED"]);

function parseRefund(json: unknown): RefundRow | null {
  const r = (json ?? {}) as Record<string, unknown>;
  const amountPaise = cashfreeAmountToPaise(r.refund_amount);
  if (typeof r.refund_id !== "string" || amountPaise === null) return null;
  return { refundId: r.refund_id, amountPaise, status: typeof r.refund_status === "string" ? r.refund_status : "PENDING" };
}

async function listCashfreeRefunds(creds: CashfreeCreds, orderId: string): Promise<RefundRow[]> {
  let res: PgResponse;
  try {
    res = await pgRequest(creds, `/orders/${orderId}/refunds`, "refunds.list", { method: "GET" });
  } catch {
    throw new CashfreeRefundError("unavailable");
  }
  if (res.status >= 500) throw new CashfreeRefundError("unavailable");
  if (res.status === 404) return [];
  if (res.status < 200 || res.status >= 300) throw new CashfreeRefundError("refused");
  return Array.isArray(res.json) ? res.json.flatMap((r) => parseRefund(r) ?? []) : [];
}

/**
 * Refund an order's payment as the vendor, up to `amountPaise` in total. It comes
 * out of the vendor's own Cashfree balance. Throws CashfreeRefundError when no
 * refund was made.
 *
 * Never refunds twice: our `refundId` is fixed per order and payment, the same
 * request carries a fixed `x-idempotency-key`, and existing refunds are read first
 * (including one the seller made on Cashfree's dashboard) and again after a
 * timeout, a 5xx or a refusal that may be a duplicate.
 */
export async function refundOrderViaCashfree(args: {
  creds: CashfreeCreds;
  orderId: string;
  refundId: string;
  amountPaise: number;
}): Promise<{ refundId: string; alreadyRefunded: boolean }> {
  const { creds, orderId, amountPaise } = args;
  if (!CASHFREE_ORDER_ID_RE.test(orderId) || !Number.isInteger(amountPaise) || amountPaise <= 0) {
    throw new CashfreeRefundError("refused");
  }

  const covering = (rows: RefundRow[]) => {
    const live = rows.filter((r) => !DEAD_REFUND.has(r.status));
    const total = live.reduce((sum, r) => sum + r.amountPaise, 0);
    return total >= amountPaise ? (live.find((r) => r.refundId === args.refundId) ?? live[0] ?? null) : null;
  };
  const findExisting = async () => {
    const found = covering(await listCashfreeRefunds(creds, orderId));
    return found ? { refundId: found.refundId, alreadyRefunded: true } : null;
  };

  const refunds = await listCashfreeRefunds(creds, orderId);
  const existing = covering(refunds);
  if (existing) return { refundId: existing.refundId, alreadyRefunded: true };
  const refunded = refunds.filter((r) => !DEAD_REFUND.has(r.status)).reduce((sum, r) => sum + r.amountPaise, 0);
  // A dead refund used its id up: a retry after one takes a numbered id.
  const deadTries = refunds.filter((r) => DEAD_REFUND.has(r.status) && r.refundId.startsWith(args.refundId)).length;
  const refundId = deadTries > 0 ? `${args.refundId}${deadTries}`.slice(0, 40) : args.refundId;

  let res: PgResponse;
  try {
    res = await pgRequest(creds, `/orders/${orderId}/refunds`, "refunds.create", {
      method: "POST",
      body: { refund_amount: paiseToRupees(amountPaise - refunded), refund_id: refundId, refund_note: "Order cancelled" },
      idempotencyKey: idempotencyUuid(refundId),
    });
  } catch {
    const found = await findExisting();
    if (found) return found;
    throw new CashfreeRefundError("unavailable");
  }

  if (res.status >= 200 && res.status < 300) {
    const created = parseRefund(res.json);
    if (created && !DEAD_REFUND.has(created.status)) return { refundId: created.refundId, alreadyRefunded: false };
    const found = await findExisting();
    if (found) return found;
    throw new CashfreeRefundError("refused");
  }
  const found = await findExisting();
  if (found) return found;
  if (res.status >= 500) throw new CashfreeRefundError("unavailable");
  if (errorMessage(res.json).includes("balance")) throw new CashfreeRefundError("insufficient_balance");
  throw new CashfreeRefundError("refused");
}

// ─── Webhook signature ──────────────────────────────────────────────

/**
 * Cashfree signs a webhook as base64(HMAC-SHA256(timestamp + rawBody, key)), sent
 * in `x-webhook-signature` with `x-webhook-timestamp`. Verify the raw body exactly
 * as received: re-serialising JSON (170.00 → 170) breaks the signature.
 */
export function verifyCashfreeWebhookSignature(
  rawBody: string,
  timestamp: string | null | undefined,
  signature: string | null | undefined,
  key: string,
): boolean {
  if (!timestamp || !signature || !key || !/^\d{9,16}$/.test(timestamp)) return false;
  const expected = crypto.createHmac("sha256", key).update(timestamp + rawBody, "utf8").digest();
  let given: Buffer;
  try {
    given = Buffer.from(signature, "base64");
  } catch {
    return false;
  }
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/** The key that signs the partner webhook: its own secret if set, else the partner API key. */
export function cashfreeWebhookKey(): string | null {
  return (
    process.env.CASHFREE_PARTNER_WEBHOOK_SECRET?.trim() || process.env.CASHFREE_PARTNER_API_KEY?.trim() || null
  );
}
