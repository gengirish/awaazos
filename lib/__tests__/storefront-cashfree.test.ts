import crypto from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  requireEnv: (key: string) => {
    const v = process.env[key];
    if (v === undefined || v === "") throw new Error(`${key} not set`);
    return v;
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import {
  CASHFREE_MERCHANT_ID_RE,
  CashfreeOauthError,
  createCashfreeState,
  parseCashfreeTokenResponse,
  readCashfreeState,
} from "@/lib/cashfree-oauth";
import { cashfreeOutcomeMessage, cashfreeConnectHref } from "@/lib/cashfree-connect";
import { onlineGateway } from "@/lib/online-payment";
import {
  cashfreePaymentKey,
  gatewayOfPaymentKey,
  issueForUnappliedCapture,
  onlinePaymentKey,
  onlineRefundId,
  paidOnlineVia,
  refundFromLabel,
  refundLeftToSeller,
} from "@/lib/payment-issue";
import {
  CASHFREE_ORDER_ID_RE,
  CashfreeApiError,
  cashfreeAmountToPaise,
  cashfreeConnectionUsable,
  cashfreeCustomerId,
  cashfreeCustomerPhone,
  cashfreeRefundId,
  cashfreeTokenNeedsRefresh,
  classifyCashfreeRefusal,
  confirmCashfreePayment,
  newCashfreeOrderId,
  verifyCashfreeWebhookSignature,
} from "@/lib/storefront-cashfree";

const NOW = new Date("2026-12-20T06:00:00.000Z");
const HOUR = 3_600_000;

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", "test-auth-secret-cashfree");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("OAuth state (nonce + signed cookie)", () => {
  it("round-trips for the vendor that started it, within Cashfree's 64-char cap", () => {
    const { state, cookie } = createCashfreeState("vendor_1", NOW);
    expect(state.length).toBeLessThanOrEqual(64);
    expect(state.length).toBeGreaterThanOrEqual(8);
    expect(cookie).not.toContain("vendor_1"); // base64url, not the raw id
    expect(readCashfreeState(state, cookie, new Date(NOW.getTime() + 60_000))).toBe("vendor_1");
  });

  it("refuses an expired, forged, swapped or missing cookie", () => {
    const a = createCashfreeState("vendor_1", NOW);
    const b = createCashfreeState("vendor_2", NOW);
    expect(readCashfreeState(a.state, a.cookie, new Date(NOW.getTime() + 11 * 60_000))).toBeNull();
    expect(readCashfreeState(a.state, b.cookie, NOW)).toBeNull();
    expect(readCashfreeState(a.state, null, NOW)).toBeNull();
    expect(readCashfreeState(null, a.cookie, NOW)).toBeNull();
    const [body] = a.cookie.split(".");
    const forged = Buffer.from(JSON.stringify({ v: "vendor_2", n: a.state, e: NOW.getTime() + 60_000 })).toString("base64url");
    expect(readCashfreeState(a.state, `${forged}.${a.cookie.split(".")[1]}`, NOW)).toBeNull();
    expect(readCashfreeState(a.state, `${body}.`, NOW)).toBeNull();
  });

  it("is keyed on AUTH_SECRET", () => {
    const { state, cookie } = createCashfreeState("vendor_1", NOW);
    vi.stubEnv("AUTH_SECRET", "another-secret");
    expect(readCashfreeState(state, cookie, NOW)).toBeNull();
  });
});

describe("parseCashfreeTokenResponse", () => {
  const good = {
    access_token: "a".repeat(40),
    refresh_token: "r".repeat(40),
    merchant_id: "CF_MERCHANT_123",
    expires_in: 86_400,
  };

  it("maps the token response, refresh lifetime under Cashfree's 90 days", () => {
    const t = parseCashfreeTokenResponse(good, NOW);
    expect(t.merchantId).toBe("CF_MERCHANT_123");
    expect(t.accessExpiresAt.getTime()).toBe(NOW.getTime() + 86_400_000);
    const days = (t.refreshExpiresAt.getTime() - NOW.getTime()) / (24 * HOUR);
    expect(days).toBeGreaterThan(80);
    expect(days).toBeLessThan(90);
  });

  it("accepts a numeric merchant id", () => {
    expect(parseCashfreeTokenResponse({ ...good, merchant_id: 98765 }, NOW).merchantId).toBe("98765");
  });

  it.each([
    { ...good, access_token: "" },
    { ...good, refresh_token: undefined },
    { ...good, merchant_id: "bad id with spaces" },
    { ...good, expires_in: 0 },
    null,
  ])("throws on a malformed response %#", (json) => {
    expect(() => parseCashfreeTokenResponse(json, NOW)).toThrow(CashfreeOauthError);
  });

  it("merchant id pattern", () => {
    expect(CASHFREE_MERCHANT_ID_RE.test("abc_DEF-123")).toBe(true);
    expect(CASHFREE_MERCHANT_ID_RE.test("ab")).toBe(false);
    expect(CASHFREE_MERCHANT_ID_RE.test("a/b/c")).toBe(false);
  });
});

describe("ids and amounts", () => {
  it("order ids are random, in Cashfree's alphabet and length", () => {
    const a = newCashfreeOrderId();
    const b = newCashfreeOrderId();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(3);
    expect(a.length).toBeLessThanOrEqual(45);
    expect(CASHFREE_ORDER_ID_RE.test(a)).toBe(true);
    expect(CASHFREE_ORDER_ID_RE.test("awz_../../orders")).toBe(false);
  });

  it("customer id is alphanumeric, stable and never the phone", () => {
    const id = cashfreeCustomerId("txn_1");
    expect(id).toMatch(/^[A-Za-z0-9]{3,50}$/);
    expect(cashfreeCustomerId("txn_1")).toBe(id);
    expect(cashfreeCustomerId("txn_2")).not.toBe(id);
  });

  it("customer phone is the 10-digit Indian mobile", () => {
    expect(cashfreeCustomerPhone("+919876543210")).toBe("9876543210");
    expect(cashfreeCustomerPhone("+911234567890")).toBeNull();
    expect(cashfreeCustomerPhone("9876543210")).toBeNull();
    expect(cashfreeCustomerPhone(null)).toBeNull();
  });

  it("refund id is stable per order and payment, alphanumeric, ≤ 40", () => {
    const id = cashfreeRefundId("txn_1", "cf_awz_x");
    expect(id).toMatch(/^[A-Za-z0-9]{1,40}$/);
    expect(cashfreeRefundId("txn_1", "cf_awz_x")).toBe(id);
    expect(cashfreeRefundId("txn_1", "cf_awz_y")).not.toBe(id);
  });

  it("amounts round-trip paise ↔ decimal rupees and refuse fractions of a paisa", () => {
    expect(cashfreeAmountToPaise(649)).toBe(64_900);
    expect(cashfreeAmountToPaise(12.5)).toBe(1250);
    expect(cashfreeAmountToPaise(0.01)).toBe(1);
    expect(cashfreeAmountToPaise(1.005)).toBeNull();
    expect(cashfreeAmountToPaise("649")).toBeNull();
    expect(cashfreeAmountToPaise(-1)).toBeNull();
  });
});

describe("tokens and connection", () => {
  it("renews the access token within an hour of expiry", () => {
    expect(cashfreeTokenNeedsRefresh(null, NOW)).toBe(true);
    expect(cashfreeTokenNeedsRefresh(new Date(NOW.getTime() + 30 * 60_000), NOW)).toBe(true);
    expect(cashfreeTokenNeedsRefresh(new Date(NOW.getTime() + 3 * HOUR), NOW)).toBe(false);
  });

  const conn = {
    cashfreeMerchantId: "CF_1",
    cashfreeAccessTokenEnc: "enc",
    cashfreeRefreshTokenEnc: "enc",
    cashfreeTokenExpiresAt: new Date(NOW.getTime() + HOUR),
    cashfreeRefreshExpiresAt: new Date(NOW.getTime() + 30 * 24 * HOUR),
    cashfreeMode: "sandbox",
  };

  function configure(mode = "sandbox") {
    vi.stubEnv("CASHFREE_PARTNER_API_KEY", "pk");
    vi.stubEnv("CASHFREE_OAUTH_CLIENT_ID", "cid");
    vi.stubEnv("CASHFREE_OAUTH_CLIENT_SECRET", "secret");
    vi.stubEnv("CASHFREE_MODE", mode);
  }

  it("usable only when configured, live and made in the deploy's mode", () => {
    expect(cashfreeConnectionUsable(conn, NOW)).toBe(false);
    configure();
    expect(cashfreeConnectionUsable(conn, NOW)).toBe(true);
    expect(cashfreeConnectionUsable({ ...conn, cashfreeRefreshExpiresAt: new Date(NOW.getTime() - 1) }, NOW)).toBe(false);
    configure("production");
    expect(cashfreeConnectionUsable(conn, NOW)).toBe(false);
  });

  it("onlineGateway: Razorpay first, then Cashfree; plan and encryption key gate both", () => {
    configure();
    const starter = { plan: "STARTER" as const, planExpiresAt: null };
    vi.stubEnv("PAYMENT_KEYS_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
    expect(onlineGateway(starter, conn, NOW)).toBe("cashfree");
    expect(
      onlineGateway(
        starter,
        { ...conn, razorpayKeyId: "rzp_test_abcdefgh", razorpayKeySecretEnc: "e", razorpayWebhookSecretEnc: "e" },
        NOW,
      ),
    ).toBe("razorpay");
    expect(onlineGateway({ plan: "FREE", planExpiresAt: null, trialEndsAt: null }, conn, NOW)).toBeNull();
    vi.stubEnv("PAYMENT_KEYS_ENCRYPTION_KEY", "");
    expect(onlineGateway(starter, conn, NOW)).toBeNull();
  });
});

describe("classifyCashfreeRefusal", () => {
  it("401 → auth, 403 → account, anything else → null", () => {
    expect(classifyCashfreeRefusal(new CashfreeApiError(401, "orders.create"))).toBe("auth");
    expect(classifyCashfreeRefusal(new CashfreeApiError(403, "orders.create"))).toBe("account");
    expect(classifyCashfreeRefusal(new CashfreeApiError(400, "orders.create"))).toBeNull();
    expect(classifyCashfreeRefusal(new CashfreeApiError(500, "orders.create"))).toBeNull();
    expect(classifyCashfreeRefusal(new Error("x"))).toBeNull();
  });
});

describe("confirmCashfreePayment", () => {
  const creds = { accessToken: "tok", merchantId: "CF_1", mode: "sandbox" as const };
  const orderId = "awz_" + "a".repeat(24);

  function mockFetch(order: Record<string, unknown>, payments: unknown = []) {
    const fetchMock = vi.fn(async (url: string) => {
      const body = url.endsWith("/payments") ? payments : { order_id: orderId, ...order };
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("PAID for the exact amount in INR → paid, with the successful payment's id", async () => {
    const f = mockFetch(
      { order_status: "PAID", order_amount: 649, order_currency: "INR" },
      [
        { payment_status: "FAILED", cf_payment_id: 1 },
        { payment_status: "SUCCESS", cf_payment_id: 5114915, payment_amount: 649 },
      ],
    );
    await expect(confirmCashfreePayment(creds, orderId, 64_900)).resolves.toEqual({ paid: true, cfPaymentId: "5114915" });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://sandbox.cashfree.com/pg/orders/${orderId}`);
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });

  it("not PAID yet → not_paid; wrong amount or currency → mismatch", async () => {
    mockFetch({ order_status: "ACTIVE", order_amount: 649, order_currency: "INR" });
    await expect(confirmCashfreePayment(creds, orderId, 64_900)).resolves.toEqual({ paid: false, reason: "not_paid" });
    mockFetch({ order_status: "PAID", order_amount: 1, order_currency: "INR" });
    await expect(confirmCashfreePayment(creds, orderId, 64_900)).resolves.toEqual({ paid: false, reason: "mismatch" });
    mockFetch({ order_status: "PAID", order_amount: 649, order_currency: "USD" });
    await expect(confirmCashfreePayment(creds, orderId, 64_900)).resolves.toEqual({ paid: false, reason: "mismatch" });
  });

  it("refuses an order id that isn't ours before any request", async () => {
    const f = mockFetch({});
    await expect(confirmCashfreePayment(creds, "../evil", 100)).rejects.toThrow(CashfreeApiError);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("verifyCashfreeWebhookSignature", () => {
  const key = "whsec_partner";
  const raw = '{"data":{"order":{"order_id":"awz_x","order_amount":170.00}},"type":"PAYMENT_SUCCESS_WEBHOOK"}';
  const ts = "1734672000000";
  const sig = crypto.createHmac("sha256", key).update(ts + raw).digest("base64");

  it("accepts Cashfree's base64 HMAC of timestamp + raw body", () => {
    expect(verifyCashfreeWebhookSignature(raw, ts, sig, key)).toBe(true);
  });

  it("refuses a changed body, timestamp, key, or a missing header", () => {
    expect(verifyCashfreeWebhookSignature(raw.replace("170.00", "170"), ts, sig, key)).toBe(false);
    expect(verifyCashfreeWebhookSignature(raw, "1734672000001", sig, key)).toBe(false);
    expect(verifyCashfreeWebhookSignature(raw, ts, sig, "other")).toBe(false);
    expect(verifyCashfreeWebhookSignature(raw, null, sig, key)).toBe(false);
    expect(verifyCashfreeWebhookSignature(raw, ts, null, key)).toBe(false);
    expect(verifyCashfreeWebhookSignature(raw, "not-a-number", sig, key)).toBe(false);
  });
});

describe("payment-issue helpers across gateways", () => {
  const none = { razorpayPaymentId: null, razorpayRefundId: null };

  it("payment keys: Razorpay's pay_ id, Cashfree's cf_<order id>", () => {
    expect(cashfreePaymentKey("awz_abc")).toBe("cf_awz_abc");
    expect(gatewayOfPaymentKey("cf_awz_abc")).toBe("cashfree");
    expect(gatewayOfPaymentKey("pay_123")).toBe("razorpay");
    expect(gatewayOfPaymentKey(null)).toBeNull();
    expect(onlinePaymentKey({ ...none, razorpayPaymentId: "pay_1" })).toBe("pay_1");
    expect(onlinePaymentKey({ ...none, cashfreeOrderId: "awz_abc", cashfreePaymentId: "5114915" })).toBe("cf_awz_abc");
    expect(onlinePaymentKey(none)).toBeNull();
  });

  it("paidOnlineVia reads either payment id; a missing field is not a payment", () => {
    expect(paidOnlineVia({ razorpayPaymentId: "pay_1" })).toBe("razorpay");
    expect(paidOnlineVia({ razorpayPaymentId: null, cashfreePaymentId: "1" })).toBe("cashfree");
    expect(paidOnlineVia({ razorpayPaymentId: null })).toBeNull();
  });

  it("refundLeftToSeller for a Cashfree order", () => {
    const cf = { ...none, cashfreeOrderId: "awz_abc", cashfreePaymentId: "1", paymentStatus: "REFUNDED" as const };
    expect(refundLeftToSeller(cf)).toBe(true);
    expect(refundLeftToSeller({ ...cf, cashfreeRefundId: "rf1" })).toBe(false);
    expect(onlineRefundId({ ...cf, cashfreeRefundId: "rf1" })).toBe("rf1");
    expect(refundLeftToSeller({ ...cf, paymentStatus: "PAID" as const })).toBe(false);
    expect(refundFromLabel("cashfree")).toContain("Cashfree");
    expect(refundFromLabel("razorpay")).toContain("Razorpay");
  });

  it("the same Cashfree payment arriving twice is not paid_twice", () => {
    const paid = {
      razorpayPaymentId: null,
      cashfreeOrderId: "awz_abc",
      cashfreePaymentId: "1",
      fulfilmentStatus: "CONFIRMED" as const,
      paymentStatus: "PAID" as const,
      paymentIssuePaymentId: null,
    };
    expect(issueForUnappliedCapture(paid, "cf_awz_abc")).toBeNull();
    expect(issueForUnappliedCapture(paid, "cf_awz_other")).toBe("paid_twice");
    expect(issueForUnappliedCapture(paid, "pay_razorpay1")).toBe("paid_twice");
    expect(issueForUnappliedCapture({ ...paid, fulfilmentStatus: "CANCELLED" }, "cf_awz_abc")).toBeNull();
  });
});

describe("Connect Cashfree links and outcomes", () => {
  it("link carries only a fixed return name", () => {
    expect(cashfreeConnectHref()).toBe("/api/vendor/payments/cashfree/connect");
    expect(cashfreeConnectHref("onboarding")).toBe("/api/vendor/payments/cashfree/connect?return=onboarding");
  });

  it("known outcomes read as themselves; an unknown one as a failed connect", () => {
    expect(cashfreeOutcomeMessage("connected").ok).toBe(true);
    expect(cashfreeOutcomeMessage("connected_inactive").ok).toBe(true);
    expect(cashfreeOutcomeMessage("denied").ok).toBe(false);
    expect(cashfreeOutcomeMessage("__proto__")).toEqual(cashfreeOutcomeMessage("error"));
  });
});
