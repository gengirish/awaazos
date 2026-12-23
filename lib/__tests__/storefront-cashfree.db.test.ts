/**
 * Storefront Cashfree routes — DB integration test. Runs only with
 * CASHFREE_DB_TEST=1 against a THROWAWAY local Postgres (never production).
 * Cashfree itself is mocked (global fetch); webhooks are signed with a known
 * test key, exactly as Cashfree signs them.
 *
 *   docker run -d --name awaazos-drops -p 5434:5432 -e POSTGRES_USER=ci \
 *     -e POSTGRES_PASSWORD=ci -e POSTGRES_DB=awaazos postgres:15-alpine
 *   DATABASE_URL=postgresql://ci:ci@localhost:5434/awaazos?schema=public \
 *     DIRECT_URL=$DATABASE_URL npx prisma migrate deploy
 *   CASHFREE_DB_TEST=1 AUTH_SECRET=dev-secret DATABASE_URL=... \
 *     npx vitest run lib/__tests__/storefront-cashfree.db.test.ts
 *
 * Route modules are imported lazily so a plain `npm test` can load and skip it.
 */
import crypto from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const ENABLED = process.env.CASHFREE_DB_TEST === "1";

type PrismaModule = typeof import("@/lib/prisma");
type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

const ACCESS_TOKEN = "cf_unit_access_token_0123456789";
const MERCHANT_ID = "CF_UNIT_MERCHANT";
const WEBHOOK_KEY = "cf_unit_webhook_key";

describe.skipIf(!ENABLED)("storefront cashfree — DB integration", { timeout: 30_000 }, () => {
  let prisma: PrismaModule["prisma"];
  let startPayment: Handler;
  let verify: Handler;
  let webhook: (req: Request) => Promise<Response>;
  const vendorIds: string[] = [];
  /** Cashfree orders the fake API knows: id → amount (rupees) and status. */
  const cfOrders = new Map<string, { amount: number; status: string }>();
  let createCalls = 0;
  /** Refunds the fake API has made, by Cashfree order (amounts in rupees), and a refusal to give. */
  const cfRefunds = new Map<string, { refund_id: string; refund_amount: number; refund_status: string }[]>();
  let cfRefundPosts = 0;
  let cfRefundRefusal: string | null = null;

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("storefront-cashfree.db.test refuses to run against a non-local DATABASE_URL");
    }
    process.env.PAYMENT_KEYS_ENCRYPTION_KEY = crypto.randomBytes(32).toString("base64");
    process.env.CASHFREE_PARTNER_API_KEY = "cf_partner_key";
    process.env.CASHFREE_OAUTH_CLIENT_ID = "cf_client";
    process.env.CASHFREE_OAUTH_CLIENT_SECRET = "cf_client_secret";
    process.env.CASHFREE_MODE = "sandbox";
    process.env.CASHFREE_PARTNER_WEBHOOK_SECRET = WEBHOOK_KEY;
    delete process.env.UPSTASH_REDIS_REST_URL; // rate limiter fails open without KV
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    ({ prisma } = await import("@/lib/prisma"));
    startPayment = (await import("@/app/api/s/[slug]/orders/[token]/cashfree/route")).POST as Handler;
    verify = (await import("@/app/api/s/[slug]/orders/[token]/cashfree/verify/route")).POST as Handler;
    webhook = (await import("@/app/api/webhooks/cashfree-partner/route")).POST;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        const auth = (init?.headers as Record<string, string>)?.Authorization;
        if (auth !== `Bearer ${ACCESS_TOKEN}`) return new Response("{}", { status: 401 });
        const u = new URL(input);
        if (init?.method === "POST" && u.pathname === "/pg/orders") {
          createCalls++;
          const body = JSON.parse(String(init.body)) as { order_id: string; order_amount: number };
          cfOrders.set(body.order_id, { amount: body.order_amount, status: "ACTIVE" });
          return Response.json({
            order_id: body.order_id,
            order_amount: body.order_amount,
            order_currency: "INR",
            order_status: "ACTIVE",
            payment_session_id: `session_${body.order_id}`,
          });
        }
        const payments = /^\/pg\/orders\/([\w-]+)\/payments$/.exec(u.pathname);
        if (payments) {
          const o = cfOrders.get(payments[1] ?? "");
          return Response.json(
            o?.status === "PAID" ? [{ payment_status: "SUCCESS", cf_payment_id: 777001, payment_amount: o.amount }] : [],
          );
        }
        const refundPath = /^\/pg\/orders\/([\w-]+)\/refunds$/.exec(u.pathname);
        if (refundPath) {
          const orderId = refundPath[1] ?? "";
          const rows = cfRefunds.get(orderId) ?? [];
          if (init?.method !== "POST") return Response.json(rows);
          cfRefundPosts++;
          if (cfRefundRefusal) return Response.json({ message: cfRefundRefusal }, { status: 400 });
          const body = JSON.parse(String(init.body)) as { refund_id: string; refund_amount: number };
          const row = { refund_id: body.refund_id, refund_amount: body.refund_amount, refund_status: "PENDING" };
          cfRefunds.set(orderId, [...rows, row]);
          return Response.json(row);
        }
        const m = /^\/pg\/orders\/([\w-]+)$/.exec(u.pathname);
        if (m) {
          const o = cfOrders.get(m[1] ?? "");
          if (!o) return new Response("{}", { status: 404 });
          return Response.json({
            order_id: m[1],
            order_amount: o.amount,
            order_currency: "INR",
            order_status: o.status,
            payment_session_id: `session_${m[1]}`,
          });
        }
        return new Response("{}", { status: 404 });
      }),
    );
  });

  afterEach(() => {
    createCalls = 0;
    cfRefundPosts = 0;
    cfRefundRefusal = null;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (!prisma) return;
    if (vendorIds.length) {
      await prisma.receipt.deleteMany({ where: { vendorId: { in: vendorIds } } });
      await prisma.transaction.deleteMany({ where: { vendorId: { in: vendorIds } } });
      await prisma.dailySummary.deleteMany({ where: { vendorId: { in: vendorIds } } });
      await prisma.vendor.deleteMany({ where: { id: { in: vendorIds } } });
    }
    await prisma.$disconnect();
  });

  async function seed(opts: { total?: number } = {}) {
    const { encryptSecret } = await import("@/lib/secret-box");
    const { cashfreeAccessTokenAad, cashfreeRefreshTokenAad } = await import("@/lib/storefront-cashfree");
    const tag = crypto.randomBytes(5).toString("hex");
    const vendor = await prisma.vendor.create({
      data: {
        slug: `cf-test-${tag}`,
        name: `Cf Test ${tag}`,
        ownerName: "Test Owner",
        plan: "PRO",
        settings: { create: { publishStorefront: true } },
      },
    });
    vendorIds.push(vendor.id);
    const now = Date.now();
    await prisma.vendorSettings.update({
      where: { vendorId: vendor.id },
      data: {
        cashfreeMerchantId: `${MERCHANT_ID}_${tag}`,
        cashfreeAccessTokenEnc: encryptSecret(ACCESS_TOKEN, cashfreeAccessTokenAad(vendor.id)),
        cashfreeRefreshTokenEnc: encryptSecret("cf_unit_refresh_token_0123456789", cashfreeRefreshTokenAad(vendor.id)),
        cashfreeTokenExpiresAt: new Date(now + 20 * 3_600_000),
        cashfreeRefreshExpiresAt: new Date(now + 60 * 86_400_000),
        cashfreeMode: "sandbox",
      },
    });
    const total = opts.total ?? 24_550;
    const token = crypto.randomBytes(24).toString("base64url");
    const txn = await prisma.transaction.create({
      data: {
        vendorId: vendor.id,
        billNumber: `AWZ-CFTEST-${tag}`,
        subtotalPaise: total,
        totalPaise: total,
        paymentMethod: "UPI",
        paymentStatus: "PENDING",
        source: "STOREFRONT",
        fulfilmentStatus: "PLACED",
        fulfilmentType: "PICKUP",
        orderToken: token,
        customerName: "Meera",
        customerPhone: "+919876543210",
        createdAt: new Date(now - 60_000),
        orderItems: { create: [{ name: "Ragi laddu", priceInPaise: total, qty: 1, totalPaise: total }] },
      },
    });
    return { vendor, txn, slug: vendor.slug, token, merchantId: `${MERCHANT_ID}_${tag}` };
  }

  const ctx = (slug: string, token: string) => ({ params: Promise.resolve({ slug, token }) });
  const post = (url: string) => new Request(url, { method: "POST" });

  function signed(body: unknown, key = WEBHOOK_KEY): Request {
    const raw = JSON.stringify(body);
    const ts = String(Date.now());
    const sig = crypto.createHmac("sha256", key).update(ts + raw).digest("base64");
    return new Request("http://localhost/api/webhooks/cashfree-partner", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-webhook-timestamp": ts, "x-webhook-signature": sig },
      body: raw,
    });
  }

  const summary = (vendorId: string) => prisma.dailySummary.findMany({ where: { vendorId } });

  it("start: creates one Cashfree order for exactly the total, then reuses it", async () => {
    const { txn, slug, token } = await seed();
    const url = `http://localhost/api/s/${slug}/orders/${token}/cashfree`;
    const first = await startPayment(post(url), ctx(slug, token));
    expect(first.status).toBe(200);
    const a = (await first.json()) as { data: { paymentSessionId: string; mode: string; amountPaise: number } };
    expect(a.data.mode).toBe("sandbox");
    expect(a.data.amountPaise).toBe(24_550);
    const row = await prisma.transaction.findUniqueOrThrow({ where: { id: txn.id }, select: { cashfreeOrderId: true } });
    expect(row.cashfreeOrderId).toMatch(/^awz_/);
    expect(cfOrders.get(row.cashfreeOrderId!)?.amount).toBe(245.5);

    const again = await startPayment(post(url), ctx(slug, token));
    const b = (await again.json()) as { data: { paymentSessionId: string } };
    expect(b.data.paymentSessionId).toBe(a.data.paymentSessionId);
    expect(createCalls).toBe(1);
  });

  it("verify before payment says not paid yet; after, marks paid and credits once", async () => {
    const { vendor, txn, slug, token } = await seed();
    const url = `http://localhost/api/s/${slug}/orders/${token}/cashfree`;
    await startPayment(post(url), ctx(slug, token));
    const { cashfreeOrderId } = await prisma.transaction.findUniqueOrThrow({
      where: { id: txn.id },
      select: { cashfreeOrderId: true },
    });

    const early = await verify(post(`${url}/verify`), ctx(slug, token));
    expect(early.status).toBe(409);
    expect(((await early.json()) as { error: string }).error).toBe("not_paid_yet");

    cfOrders.get(cashfreeOrderId!)!.status = "PAID";
    const ok = await verify(post(`${url}/verify`), ctx(slug, token));
    expect(ok.status).toBe(200);
    const paid = await prisma.transaction.findUniqueOrThrow({
      where: { id: txn.id },
      select: { paymentStatus: true, fulfilmentStatus: true, cashfreePaymentId: true, paymentIssue: true },
    });
    expect(paid).toMatchObject({ paymentStatus: "PAID", fulfilmentStatus: "CONFIRMED", cashfreePaymentId: "777001", paymentIssue: null });

    // The webhook for the same payment, after verify: idempotent, not "paid twice".
    const hook = await webhook(signed({ type: "PAYMENT_SUCCESS_WEBHOOK", data: { order: { order_id: cashfreeOrderId } } }));
    expect(hook.status).toBe(200);
    const after = await prisma.transaction.findUniqueOrThrow({ where: { id: txn.id }, select: { paymentIssue: true } });
    expect(after.paymentIssue).toBeNull();
    const rows = await summary(vendor.id);
    expect(rows.reduce((s, r) => s + r.totalRevenuePaise, 0)).toBe(24_550);
  });

  it("webhook: signature first; a success Cashfree doesn't show yet asks for a retry; then pays", async () => {
    const { vendor, txn, slug, token, merchantId } = await seed();
    await startPayment(post(`http://localhost/api/s/${slug}/orders/${token}/cashfree`), ctx(slug, token));
    const { cashfreeOrderId } = await prisma.transaction.findUniqueOrThrow({
      where: { id: txn.id },
      select: { cashfreeOrderId: true },
    });
    const event = { type: "PAYMENT_SUCCESS_WEBHOOK", data: { order: { order_id: cashfreeOrderId } } };

    expect((await webhook(signed(event, "wrong-key"))).status).toBe(400);
    expect((await webhook(signed(event))).status).toBe(500); // Cashfree still says ACTIVE

    // Naming another merchant: acknowledged, nothing changes.
    cfOrders.get(cashfreeOrderId!)!.status = "PAID";
    const foreign = await webhook(signed({ ...event, data: { ...event.data, merchant_id: "SOMEONE_ELSE" } }));
    expect(foreign.status).toBe(200);
    expect(
      (await prisma.transaction.findUniqueOrThrow({ where: { id: txn.id }, select: { paymentStatus: true } })).paymentStatus,
    ).toBe("PENDING");

    const ok = await webhook(signed({ ...event, data: { ...event.data, merchant_id: merchantId } }));
    expect(ok.status).toBe(200);
    const row = await prisma.transaction.findUniqueOrThrow({
      where: { id: txn.id },
      select: { paymentStatus: true, cashfreePaymentId: true },
    });
    expect(row).toEqual({ paymentStatus: "PAID", cashfreePaymentId: "777001" });
    // Twice through the webhook: still one credit.
    expect((await webhook(signed(event))).status).toBe(200);
    expect((await summary(vendor.id)).reduce((s, r) => s + r.totalRevenuePaise, 0)).toBe(24_550);
  });

  it("unlink webhook clears that merchant's link, and online pay goes off", async () => {
    const { vendor, merchantId } = await seed();
    const res = await webhook(signed({ type: "merchant.unlinked", data: { merchant_id: merchantId } }));
    expect(res.status).toBe(200);
    const s = await prisma.vendorSettings.findUniqueOrThrow({
      where: { vendorId: vendor.id },
      select: { cashfreeMerchantId: true, cashfreeAccessTokenEnc: true },
    });
    expect(s).toEqual({ cashfreeMerchantId: null, cashfreeAccessTokenEnc: null });
  });

  it("refund now: a Cashfree refund the seller had to leave is made later, exactly once", async () => {
    const { vendor, txn, slug, token } = await seed();
    const url = `http://localhost/api/s/${slug}/orders/${token}/cashfree`;
    await startPayment(post(url), ctx(slug, token));
    const { cashfreeOrderId } = await prisma.transaction.findUniqueOrThrow({ where: { id: txn.id }, select: { cashfreeOrderId: true } });
    cfOrders.get(cashfreeOrderId!)!.status = "PAID";
    expect((await verify(post(`${url}/verify`), ctx(slug, token))).status).toBe(200);

    const { prepareOrderMoney } = await import("@/lib/storefront-order-refund");
    const { applyStorefrontOrderAction } = await import("@/lib/storefront-order-actions");
    const { refundLeftToSeller } = await import("@/lib/payment-issue");
    const scope = { id: txn.id, vendorId: vendor.id, source: "STOREFRONT" as const, dropId: null };
    const act = async (action: "cancel" | "refund_now", refund?: "manual") => {
      const money = await prepareOrderMoney({ scope, action, refund, canRefund: true });
      return prisma.$transaction((tx) => applyStorefrontOrderAction(tx, { scope, action, dropStatus: null, ...money }));
    };
    const failure = (p: Promise<unknown>) =>
      p.then(
        () => null,
        (e: { status?: number; code?: string; reason?: string }) => ({ status: e.status, code: e.code, reason: e.reason }),
      );

    cfRefundRefusal = "Insufficient balance in your account to process refund";
    expect(await failure(act("cancel"))).toMatchObject({ code: "refund_failed", reason: "insufficient_balance" });
    await act("cancel", "manual");
    const read = () => prisma.transaction.findUniqueOrThrow({ where: { id: txn.id } });
    expect(refundLeftToSeller(await read())).toBe(true);

    expect(await failure(act("refund_now"))).toEqual({ status: 409, code: "refund_failed", reason: "insufficient_balance" });
    cfRefundRefusal = null;
    cfRefundPosts = 0;
    await act("refund_now");
    const row = await read();
    expect(cfRefundPosts).toBe(1);
    expect(row.cashfreeRefundId).toBe(cfRefunds.get(cashfreeOrderId!)?.[0]?.refund_id);
    expect(row.razorpayRefundId).toBeNull();
    expect(refundLeftToSeller(row)).toBe(false);
    expect(await failure(act("refund_now"))).toMatchObject({ status: 409, code: "invalid_state" });
    expect(cfRefundPosts).toBe(1);
    // Revenue was reversed at cancel and is not touched again.
    expect((await summary(vendor.id)).reduce((sum, r) => sum + r.totalRevenuePaise, 0)).toBe(0);
  });
});
