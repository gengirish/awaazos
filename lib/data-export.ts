/**
 * Settings → Account → Download my data: what goes in the ZIP (DPDP right to
 * access). Pure; the queries are in `lib/data-export-server.ts`, the route is
 * `GET /api/me/export`.
 *
 * Every table lists the columns it carries, and every other column of its
 * Prisma model sits in `notExported` with the reason. A test
 * (`lib/__tests__/data-export.test.ts`) walks the schema and fails when a model
 * gains a column that is in neither list, so a new secret can never ride out
 * in the export unnoticed: someone has to decide.
 *
 * Buyers' names, phone numbers and delivery addresses ARE exported in full
 * (orders.csv). It is the seller's own order book, the one written exception
 * to "exports carry last-4 only" (CLAUDE.md, PII boundary).
 */

import { BRAND_NAME } from "@/lib/brand";
import { SUPPORT_EMAIL } from "@/lib/business-contact";
import { csvFileForExcel, csvRupees, csvText } from "@/lib/csv";
import { formatIstDate, formatIstDateTime } from "@/lib/datetime";

/** A Prisma model's columns as the export treats them. */
export type ExportModel = {
  /** Prisma model name, as in schema.prisma. */
  model: string;
  /** Columns written out, in this order. */
  fields: readonly string[];
  /** `@db.Date` columns: written as a day, not a time. */
  dayFields?: readonly string[];
  /** Every other column, with why it stays out. */
  notExported?: Readonly<Record<string, string>>;
};

/** One CSV inside each store's folder. */
export type ExportTable = ExportModel & {
  file: string;
  /** What the file holds, for README.txt. */
  about: string;
  /** Prisma `where` that keeps the rows to this store. */
  scope: (vendorId: string) => Record<string, unknown>;
};

/** Left out of every store table: each folder is one store. */
export const ALWAYS_LEFT_OUT: Readonly<Record<string, string>> = {
  vendorId: "the same store on every row; the folder names it",
};

const byVendor = (vendorId: string) => ({ vendorId });

/** Your login: account.json. */
export const ACCOUNT_MODEL: ExportModel = {
  model: "User",
  fields: ["id", "name", "email", "emailVerified", "image", "role", "passwordChangedAt", "legalAcceptedAt", "legalVersion", "createdAt", "updatedAt"],
  notExported: { passwordHash: "secret: a one-way scramble of your password" },
};

/** The people you named to use your data rights (Settings → Nominee): account.json, "nominees". */
export const NOMINEE_MODEL: ExportModel = {
  model: "DataNominee",
  fields: ["name", "email", "phone", "createdAt", "updatedAt"],
  notExported: {
    id: "our internal id for the row",
    userId: "always you",
    position: "the order on the form; the list keeps it",
  },
};

/** The store's profile: `store` in store.json. */
export const STORE_MODEL: ExportModel = {
  model: "Vendor",
  fields: [
    "id", "slug", "name", "ownerName", "phone", "email", "upiId", "upiName", "upiQrUrl",
    "logoUrl", "bannerUrl", "backgroundUrl", "plan", "planExpiresAt", "trialEndsAt",
    "stallType", "stallTypeOther", "city", "state", "gstin", "isActive", "onboardingDone",
    "onboardingStep", "isDemo", "demoExpiresAt", "customPricePaise", "createdAt", "updatedAt",
  ],
  notExported: {
    demoExternalRef: "our sales team's own reference",
    referredByVendorId: "another store's id",
  },
};

/** The store's settings: `settings` in store.json. */
export const SETTINGS_MODEL: ExportModel = {
  model: "VendorSettings",
  fields: [
    "id", "sendWhatsappReceipt", "autoPrintReceipt", "taxEnabled", "taxPercent",
    "discountEnabled", "whatsappNumber", "acceptWhatsappOrders", "showWhatsappOnStore",
    "instagramHandle", "whatsappCommunityUrl", "tagline", "voiceLang", "receiptFooter",
    "receiptPaper", "theme", "hsnDefault", "publishStorefront", "fssaiNumber",
    "acceptPayOnDelivery", "acceptMenuOrders", "menuFulfilmentMode", "menuDeliveryFeePaise",
    "menuPickupNote", "menuSlots", "deliveryAreas", "deliveryRiders", "razorpayKeyId",
    "razorpayAccountId", "razorpaySubId", "razorpaySubStatus", "razorpaySubCancelAtEnd",
    "billingInterval", "razorpayCustomerId", "costMethod", "cashfreeMerchantId", "cashfreeMode",
  ],
  notExported: {
    vendorId: ALWAYS_LEFT_OUT.vendorId!,
    razorpayKeySecretEnc: "secret: your Razorpay key secret",
    razorpayWebhookSecretEnc: "secret: your Razorpay webhook secret",
    razorpayAccessTokenEnc: "secret: Razorpay connection token",
    razorpayRefreshTokenEnc: "secret: Razorpay connection token",
    razorpayPublicToken: "Razorpay connection token",
    razorpayTokenExpiresAt: "about the Razorpay connection tokens",
    razorpayRefreshExpiresAt: "about the Razorpay connection tokens",
    cashfreeAccessTokenEnc: "secret: Cashfree connection token",
    cashfreeRefreshTokenEnc: "secret: Cashfree connection token",
    cashfreeTokenExpiresAt: "about the Cashfree connection tokens",
    cashfreeRefreshExpiresAt: "about the Cashfree connection tokens",
  },
};

/** One CSV per table, in README order. */
export const STORE_TABLES: readonly ExportTable[] = [
  {
    file: "items.csv",
    about: "everything you sell: name, price, stock, category, description",
    model: "MenuItem",
    scope: byVendor,
    fields: [
      "id", "name", "slug", "category", "priceInPaise", "priceIsSample", "costInPaise", "isAvailable", "showOnline",
      "isPopular", "sortOrder", "emoji", "aliases", "tags", "unit", "description", "details",
      "highlights", "foodType", "hsnCode", "imageUrl", "stockQty", "stockCountedAt", "lowStockAt",
      "archivedAt", "createdAt", "updatedAt",
    ],
  },
  {
    file: "item-sizes.csv",
    about: "sizes and colours of an item (menuItemId is its id in items.csv)",
    model: "ItemVariant",
    scope: byVendor,
    fields: [
      "id", "menuItemId", "label", "priceInPaise", "costInPaise", "isAvailable", "sortOrder",
      "stockQty", "stockCountedAt", "lowStockAt", "imageUrl", "createdAt", "updatedAt",
    ],
  },
  {
    file: "item-photos.csv",
    about: "the web address of each extra item photo",
    model: "MenuItemImage",
    scope: byVendor,
    fields: ["id", "menuItemId", "url", "sortOrder", "createdAt"],
  },
  {
    file: "stock-purchases.csv",
    about: "stock you bought, with what it cost",
    model: "StockPurchase",
    scope: byVendor,
    fields: ["id", "menuItemId", "variantId", "variantLabel", "qty", "unitCostInPaise", "purchasedAt", "createdByUserId", "createdAt"],
  },
  {
    file: "offers.csv",
    about: "your offers and discounts",
    model: "Offer",
    scope: byVendor,
    fields: [
      "id", "name", "description", "eligibility", "eligibleItemIds", "eligibleTag", "minQty",
      "minOrderPaise", "requiredTag", "requiredTagQty", "discountType", "percentBps", "freeItemId",
      "freeItemQty", "onMenuOrders", "onDrops", "onPos", "dropIds", "isActive", "startsAt", "endsAt",
      "createdAt", "updatedAt",
    ],
  },
  {
    file: "pre-orders.csv",
    about: "your pre-orders: date, cut-off, pickup or delivery",
    model: "Drop",
    scope: byVendor,
    dayFields: ["date"],
    fields: [
      "id", "title", "note", "date", "status", "opensAt", "closesAt", "fulfilmentMode",
      "fulfilmentStartsAt", "fulfilmentEndsAt", "pickupNote", "deliveryFeePaise", "frozenAt",
      "showEverydayMenu", "createdAt", "updatedAt",
    ],
  },
  {
    file: "pre-order-items.csv",
    about: "what each pre-order offered (dropId is its id in pre-orders.csv)",
    model: "DropItem",
    scope: (vendorId) => ({ drop: { vendorId } }),
    fields: ["id", "dropId", "menuItemId", "priceInPaise", "maxQty", "perOrderLimit", "sortOrder"],
  },
  {
    file: "orders.csv",
    about: "every order and counter sale, with the buyer's name, phone and address",
    model: "Transaction",
    scope: byVendor,
    fields: [
      "id", "billNumber", "createdAt", "source", "orderChannel", "dropId", "customerName",
      "customerPhone", "subtotalPaise", "discountPaise", "offerId", "offerName", "taxPaise",
      "deliveryFeePaise", "totalPaise", "advancePaidPaise", "paymentMethod", "paymentStatus",
      "paidAt", "paymentClaimedAt", "paymentRejectedAt", "upiRef", "razorpayOrderId",
      "razorpayPaymentId", "razorpayRefundId", "cashfreeOrderId", "cashfreePaymentId", "cashfreeRefundId", "paymentIssue", "paymentIssuePaymentId", "paymentIssueAt",
      "paymentLinkUrl", "cashReceivedPaise", "changeGivenPaise",
      "fulfilmentType", "fulfilmentStatus", "fulfilAt", "fulfilUntil", "deliveryAddress",
      "deliveryLocality", "deliveryLandmark", "deliveryPincode", "readyAt", "outForDeliveryAt",
      "riderName", "buyerReceivedAt", "deliveredAt", "cancelledAt", "cancelledBy", "cancelReason", "cancelNote",
      "cancelRequestedAt", "cancelRequestReason", "cancelRequestNote", "cancelRequestKeptAt", "archivedAt", "notes",
      "voiceTranscript", "isSample", "updatedAt",
    ],
    notExported: {
      orderToken: "secret: the buyer's private order link",
      riderToken: "secret: the rider's private delivery link",
      paymentProofUrl: "a private file; see the payment screenshot on the order in the app",
      clientRef: "the till's duplicate-check code",
      customerId: "the buyer's account id with us",
    },
  },
  {
    file: "order-lines.csv",
    about: "the items in each order (transactionId is its id in orders.csv)",
    model: "OrderItem",
    scope: (vendorId) => ({ transaction: { vendorId } }),
    fields: [
      "id", "transactionId", "menuItemId", "variantId", "dropItemId", "name", "qty",
      "priceInPaise", "discountPaise", "totalPaise", "costInPaise", "isGift",
    ],
  },
  {
    file: "receipts.csv",
    about: "the receipt for each order",
    model: "Receipt",
    scope: byVendor,
    fields: ["id", "transactionId", "receiptNumber", "whatsappSent", "whatsappSentAt", "deliveredTo", "pdfUrl", "createdAt"],
    notExported: { publicToken: "secret: the receipt's private link" },
  },
  {
    file: "order-ratings.csv",
    about: "ratings and comments buyers left on their orders",
    model: "OrderFeedback",
    scope: byVendor,
    fields: ["id", "transactionId", "rating", "comment", "createdAt"],
  },
  {
    file: "daily-totals.csv",
    about: "sales totals for each day",
    model: "DailySummary",
    scope: byVendor,
    dayFields: ["date"],
    fields: ["id", "date", "totalTransactions", "totalItemsSold", "totalRevenuePaise", "cashRevenuePaise", "upiRevenuePaise", "createdAt", "updatedAt"],
  },
  {
    file: "expenses.csv",
    about: "expenses you entered for profit",
    model: "Expense",
    scope: byVendor,
    dayFields: ["spentOn", "endedOn"],
    fields: ["id", "spentOn", "category", "amountPaise", "note", "dropId", "repeatsMonthly", "endedOn", "createdByUserId", "createdAt", "updatedAt"],
  },
  {
    file: "staff.csv",
    about: "people with access to the store, and their role",
    model: "StaffMember",
    scope: byVendor,
    fields: ["id", "userId", "name", "phone", "role", "isActive", "createdAt"],
  },
  {
    file: "plan-payments.csv",
    about: `your ${BRAND_NAME} plan's payments and changes`,
    model: "SubscriptionEvent",
    scope: byVendor,
    fields: ["id", "createdAt", "event", "status", "amountPaise", "subscriptionId", "paymentId", "currentEnd", "razorpayEventId"],
  },
  {
    file: "referral-credits.csv",
    about: "months refunded to you for referring other sellers",
    model: "ReferralCredit",
    scope: byVendor,
    fields: ["id", "createdAt", "months", "chargePaise", "refundPaise", "status", "paymentId", "sourceEventId", "razorpayRefundId", "refundedAt"],
    notExported: { lastError: "our internal error message" },
  },
  {
    file: "support-access.csv",
    about: `times you let ${BRAND_NAME} support look at your store`,
    model: "SupportAccessGrant",
    scope: byVendor,
    fields: ["id", "grantedByUserId", "startsAt", "endsAt", "revokedAt", "createdAt"],
  },
  {
    file: "support-access-views.csv",
    about: "which screens support opened during that access",
    model: "SupportAccessLog",
    scope: byVendor,
    fields: ["id", "grantId", "view", "createdAt"],
    notExported: { adminUserId: "our support person's internal id" },
  },
  {
    file: "voice-orders.csv",
    about: "what the till heard when you spoke an order (kept 90 days)",
    model: "VoiceParseLog",
    scope: byVendor,
    fields: ["id", "createdAt", "transcript", "lang", "sttSource", "modelUsed", "escalated", "itemCount", "confidence", "unmatched", "latencyMs"],
  },
  {
    file: "owner-survey.csv",
    about: "your answers to our owner survey",
    model: "OwnerSurveyResponse",
    scope: byVendor,
    fields: ["id", "pains", "topPain", "weeklyOrders", "maxWeeklyOrders", "willingToPay", "comment", "createdAt", "updatedAt"],
  },
  {
    file: "phone-alerts.csv",
    about: "phones and computers that get order alerts",
    model: "PushSubscription",
    scope: byVendor,
    fields: ["id", "userId", "label", "createdAt", "lastSuccessAt", "failureCount"],
    notExported: {
      endpoint: "the device's private alert address",
      p256dh: "secret: the device's alert key",
      auth: "secret: the device's alert key",
    },
  },
];

/** Models deliberately not exported at all, with why (README and the schema test). */
export const MODELS_NOT_EXPORTED: Readonly<Record<string, string>> = {
  BillSequence: "an internal counter for bill numbers",
  DemoHandover: "our sales team's records",
  DemoAuditLog: "our sales team's records",
  DemoPipeline: "our sales team's records",
  DemoClaimVerification: "our sales team's records",
  SelfServeDemo: "a scrambled key for the demo link you made, used only to keep that demo",
  CommunityMember: "community listings are public on the community page",
  AffiliateReferral: "our partner programme's records",
  ReferralReward: "our referral records (your refunds are in referral-credits.csv)",
};

/** Money columns are integer paise named `…Paise` / `…InPaise`. */
export function isPaiseField(field: string): boolean {
  return /Paise$/.test(field);
}

/** CSV header: money columns say they are rupees ("totalRupees"). */
export function exportHeader(field: string): string {
  return isPaiseField(field) ? field.replace(/(In)?Paise$/, "Rupees") : field;
}

/** One CSV cell: rupees from paise, IST times, lists joined with "; ", text formula-guarded. */
export function exportCell(field: string, value: unknown, isDay = false): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return csvText(isDay ? formatIstDate(value) : formatIstDateTime(value));
  if (typeof value === "number") {
    return isPaiseField(field) && Number.isInteger(value) ? csvRupees(value) : String(value);
  }
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "string") return csvText(value);
  if (Array.isArray(value)) return csvText(value.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join("; "));
  if (typeof value === "bigint") return String(value);
  return csvText(JSON.stringify(value));
}

/** A whole CSV file for one table (Excel-safe: BOM, CRLF). */
export function tableCsv(table: ExportModel, rows: readonly Record<string, unknown>[]): string {
  const days = new Set(table.dayFields ?? []);
  return csvFileForExcel([
    table.fields.map(exportHeader),
    ...rows.map((row) => table.fields.map((f) => exportCell(f, row[f], days.has(f)))),
  ]);
}

/** Prisma `select` for exactly the exported columns. */
export function selectFor(model: ExportModel): Record<string, true> {
  return Object.fromEntries(model.fields.map((f) => [f, true]));
}

/** `awaazdo-data-2026-12-14.zip`, dated in IST. */
export function exportFileName(now: Date): string {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
  return `${BRAND_NAME.toLowerCase()}-data-${day}.zip`;
}

/** Vercel answers at most 4.5 MB from a function; stay under it. */
export const MAX_EXPORT_BYTES = 4_400_000;

export type ExportedStore = { name: string; slug: string };

/** README.txt at the top of the ZIP. */
export function readmeText(input: { email: string; now: Date; stores: readonly ExportedStore[] }): string {
  const lines: string[] = [
    `Your ${BRAND_NAME} data`,
    `Downloaded ${formatIstDateTime(input.now)} IST for ${input.email}.`,
    "",
    "account.json: your login (name, email, when you joined), the stores you belong to, and the nominees you named.",
    "",
  ];
  if (input.stores.length === 0) {
    lines.push("You don't own a store, so there are no store folders. A store's owner can download its data.", "");
  } else {
    lines.push("stores/: one folder for each store you own, named after its store link.");
    for (const s of input.stores) lines.push(`  stores/${s.slug}/  ${s.name}`);
    lines.push("", "In each store's folder:", "  store.json: the store's profile and settings.");
    for (const t of STORE_TABLES) lines.push(`  ${t.file}: ${t.about}.`);
    lines.push(
      "",
      "Reading the files",
      "- Open a .csv file in Excel or Google Sheets.",
      "- Amounts in the .csv files are rupees (the columns ending in Rupees). store.json keeps",
      "  amounts in paise: 100 paise is 1 rupee.",
      "- Times in the .csv files are India time (IST), DD/MM/YYYY. store.json uses UTC.",
      "- The id columns link the files: an order line's transactionId is the id of its order",
      "  in orders.csv, and menuItemId is the id of the item in items.csv.",
      "",
      "Your buyers' details",
      "orders.csv has your buyers' names, phone numbers and delivery addresses, as you collected",
      "them for your orders. Keep this file safe, and use those details only for your orders.",
      "",
    );
  }
  lines.push(
    "Not included",
    "- Secrets: your password, your Razorpay key secret and webhook secret, the Razorpay and",
    "  Cashfree connection tokens, and the private links we send to buyers and riders.",
    "- Photo files and payment screenshots themselves. items.csv and item-photos.csv list the",
    "  photos' web addresses; payment screenshots stay on the order in the app.",
    "- Stores where you are a manager or cashier. Their owner can download them.",
    "- Our own records about your store, such as sales notes and internal counters.",
    "",
    `Questions: write to ${SUPPORT_EMAIL}.`,
  );
  return `${lines.join("\r\n")}\r\n`;
}
