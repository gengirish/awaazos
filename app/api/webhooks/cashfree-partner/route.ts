import { NextResponse } from "next/server";

import { CASHFREE_MERCHANT_ID_RE } from "@/lib/cashfree-oauth";
import { prisma } from "@/lib/prisma";
import { getClientIp, tooManyRequests, webhookRateLimit } from "@/lib/ratelimit";
import {
  CASHFREE_ORDER_ID_RE,
  CLEARED_CASHFREE_COLUMNS,
  cashfreeWebhookKey,
  confirmCashfreePayment,
  getVendorCashfreeCreds,
  verifyCashfreeWebhookSignature,
} from "@/lib/storefront-cashfree";
import { alertSellerOnlinePaid } from "@/lib/storefront-online-paid";
import { applyOnlineCapture } from "@/lib/storefront-payment-issue";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Partner webhook of our Cashfree partner app: one URL for every store linked with
 * "Connect Cashfree" (lib/cashfree-oauth.ts). Payment success and the seller
 * unlinking their account.
 *
 * The key is platform-wide (CASHFREE_PARTNER_WEBHOOK_SECRET, else the partner API
 * key), so the signature is verified BEFORE ANY database read, on the raw body.
 * Then nothing in the body is trusted beyond which order it is about: the order is
 * found by our own Cashfree order id (random, unique), and is marked paid only after
 * Cashfree's record, fetched as that store, says PAID for the order's own amount.
 *
 * Cashfree's docs name the events two ways (`PAYMENT_SUCCESS_WEBHOOK` in `type` for PG
 * webhooks, `payment.success` / `merchant.unlinked` for partner ones), so both are read.
 *
 * 200 for anything handled, irrelevant or unmatched; 500 for our own failures and
 * for a success Cashfree's record doesn't show yet (Cashfree retries 4xx/5xx); 503
 * when no key is configured. Never logs the body, signature, key or any customer field.
 *
 * Excluded from middleware by the `api/webhooks` matcher in middleware.ts.
 */

const MAX_BODY_BYTES = 256 * 1024;
const PAYMENT_SUCCESS = new Set(["PAYMENT_SUCCESS_WEBHOOK", "payment.success", "PAYMENT_SUCCESS"]);
const UNLINKED = new Set(["merchant.unlinked", "MERCHANT_UNLINKED", "MERCHANT_UNLINKED_WEBHOOK"]);

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);
const str = (v: unknown): string | null =>
  typeof v === "string" && v.length > 0 ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : null;

function ack() {
  return NextResponse.json({ ok: true });
}
function retry() {
  return NextResponse.json({ error: "Internal server error" }, { status: 500 });
}

export async function POST(req: Request) {
  const rl = await webhookRateLimit.check(`cashfree-partner:${getClientIp(req)}`);
  if (!rl.ok) return tooManyRequests(rl, "webhook-cashfree-partner");

  const key = cashfreeWebhookKey();
  if (!key) {
    console.error(JSON.stringify({ event: "webhook_cf_partner_key_missing" }));
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }

  const rawBody = await req.text();
  if (
    Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES ||
    !verifyCashfreeWebhookSignature(
      rawBody,
      req.headers.get("x-webhook-timestamp"),
      req.headers.get("x-webhook-signature"),
      key,
    )
  ) {
    return NextResponse.json({ error: "invalid_signature" }, { status: 400 });
  }

  // ── Verified. ──
  let body: Json | null;
  try {
    body = obj(JSON.parse(rawBody));
  } catch {
    body = null;
  }
  if (!body) return ack();
  const data = obj(body.data);
  const event = str(body.type) ?? str(body.event) ?? "";

  if (UNLINKED.has(event)) {
    const merchantId = str(data?.merchant_id) ?? str(body.merchant_id);
    if (!merchantId || !CASHFREE_MERCHANT_ID_RE.test(merchantId)) return ack();
    try {
      const res = await prisma.vendorSettings.updateMany({
        where: { cashfreeMerchantId: merchantId },
        data: CLEARED_CASHFREE_COLUMNS,
      });
      console.info(JSON.stringify({ event: "storefront_cashfree_unlinked_by_seller", stores: res.count }));
      return ack();
    } catch (e) {
      console.error(
        JSON.stringify({ event: "webhook_cf_partner_failed", cfEvent: event, error: e instanceof Error ? e.name : "unknown" }),
      );
      return retry();
    }
  }

  if (!PAYMENT_SUCCESS.has(event)) return ack();
  const orderId = str(obj(data?.order)?.order_id) ?? str(data?.order_id);
  if (!orderId || !CASHFREE_ORDER_ID_RE.test(orderId)) return ack();
  const bodyPaymentId = str(obj(data?.payment)?.cf_payment_id);
  const bodyMerchantId = str(data?.merchant_id) ?? str(body.merchant_id);

  try {
    const txn = await prisma.transaction.findFirst({
      where: { cashfreeOrderId: orderId, source: "STOREFRONT" },
      select: { id: true, vendorId: true, totalPaise: true, vendor: { select: { settings: { select: { cashfreeMerchantId: true } } } } },
    });
    if (!txn) {
      console.warn(JSON.stringify({ event: "webhook_cf_orders_unmatched", cfEvent: event }));
      return ack();
    }
    // When Cashfree names the account, it must be the store's own.
    if (bodyMerchantId && bodyMerchantId !== txn.vendor.settings?.cashfreeMerchantId) {
      console.warn(JSON.stringify({ event: "webhook_cf_orders_wrong_merchant", vendorId: txn.vendorId }));
      return ack();
    }
    const creds = await getVendorCashfreeCreds(txn.vendorId);
    if (!creds) {
      // Unlinked since: we can't read Cashfree's record, so we can't mark it paid.
      console.warn(JSON.stringify({ event: "webhook_cf_orders_no_link", vendorId: txn.vendorId, transactionId: txn.id }));
      return ack();
    }
    const confirmed = await confirmCashfreePayment(creds, orderId, txn.totalPaise);
    if (!confirmed.paid) {
      console.warn(
        JSON.stringify({ event: "webhook_cf_orders_unconfirmed", reason: confirmed.reason, vendorId: txn.vendorId, transactionId: txn.id }),
      );
      // Not PAID yet: Cashfree's record may lag its own webhook, so ask for a retry.
      // A different amount or currency won't change on a retry.
      return confirmed.reason === "not_paid" ? retry() : ack();
    }

    const { marked, issue } = await applyOnlineCapture({
      vendorId: txn.vendorId,
      transactionId: txn.id,
      capture: { gateway: "cashfree", cashfreeOrderId: orderId, cashfreePaymentId: confirmed.cfPaymentId ?? bodyPaymentId },
    });
    console.info(
      JSON.stringify({
        event: marked ? "storefront_cf_paid" : "storefront_cf_paid_unapplied",
        via: "partner_webhook",
        vendorId: txn.vendorId,
        transactionId: txn.id,
      }),
    );
    // A flagged payment has already sent its own alert: one push per payment.
    if (marked && !issue) await alertSellerOnlinePaid(txn.vendorId, txn.id);
    return ack();
  } catch (e) {
    console.error(
      JSON.stringify({
        event: "webhook_cf_orders_failed",
        error: e instanceof Error ? e.name : "unknown",
        code: (e as { code?: unknown } | null)?.code ?? null,
      }),
    );
    return retry();
  }
}
