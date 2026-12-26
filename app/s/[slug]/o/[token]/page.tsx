import type { Metadata } from "next";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Circle,
  CircleDot,
  Clock,
  MapPin,
  Megaphone,
  MessageCircle,
  QrCode,
  ShoppingBag,
  UsersRound,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";

import { BuyerCancelButton } from "@/components/storefront/BuyerCancelButton";
import { BuyerReceivedButton } from "@/components/storefront/BuyerReceivedButton";
import { OrderAgainButton } from "@/components/storefront/OrderAgainButton";
import { OrderFeedbackForm } from "@/components/storefront/OrderFeedbackForm";
import { OnlinePayFlow } from "@/components/storefront/OnlinePayFlow";
import { OrderLinkActions } from "@/components/storefront/OrderLinkActions";
import { StoreInstall } from "@/components/storefront/StoreInstall";
import { OrderRefresh } from "@/components/storefront/OrderRefresh";
import { OtherCartsNotice } from "@/components/storefront/OtherCartsNotice";
import { PaidClaimForm } from "@/components/storefront/PaidClaimForm";
import { PoweredByFooter } from "@/components/storefront/PoweredByFooter";
import { SoldByNotice } from "@/components/storefront/SoldByNotice";
import { SaveQrButton } from "@/components/storefront/SaveQrButton";
import { StoreOwnUpiQr } from "@/components/storefront/StoreOwnUpiQr";
import { UpiPayOptions } from "@/components/storefront/UpiPayOptions";
import { UpiQrImage } from "@/components/storefront/UpiQrImage";
import { buyerCanCancel, buyerCancelReasonLabel, cancelledByBuyer } from "@/lib/buyer-cancel";
import { buyerCanRequestCancel, cancelRequestState } from "@/lib/cancel-request";
import { cancelledBySeller, sellerCancelBuyerLabel } from "@/lib/seller-cancel";
import { formatINR, paiseToRupees } from "@/lib/currency";
import { notExpiredDemoWhere } from "@/lib/demo-guard";
import { orderDisplayState, PENDING_HOLD_MINUTES } from "@/lib/drops";
import { formatFulfilmentWindow, formatIstDate, formatIstTime, formatWindowWithDay } from "@/lib/drops-time";
import { orderSlotLabel } from "@/lib/menu-slots";
import {
  buyerWhatsappNumber,
  formatWhatsAppOrderMessage,
  handedOverLabel,
  holdMinutesLeft,
  orderStatusLabel,
  payOnDeliveryLabel,
  whatsappChatLink,
  type StatusTone,
} from "@/lib/storefront-order";
import { discountLabel } from "@/lib/offer-label";
import { orderIsOver, planOrderAgain } from "@/lib/order-again";
import { RATING_WORDS } from "@/lib/order-feedback";
import { loadOrderableNow } from "@/lib/order-again-server";
import { paymentProofEnabled } from "@/lib/payment-proof";
import { PAY_NOW_PARAM } from "@/lib/storefront-direct-pay";
import { prisma } from "@/lib/prisma";
import { ONLINE_CRED_SELECT, onlineGateway } from "@/lib/online-payment";
import { appBaseUrl } from "@/lib/storefront-razorpay";
import { qrPngDataUrl, qrSvgDataUrl } from "@/lib/qr";
import { buildUpiDeepLink } from "@/lib/upi";
import { cn } from "@/lib/utils";
import { whatsappCommunityLabel, whatsappCommunityLink } from "@/lib/whatsapp-community";
import { storeThemeAttribute } from "@/lib/store-theme";
import { BRAND_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Buyer's order page — reached only via the 192-bit `orderToken` handed back at
 * checkout. Same gate as the storefront (active vendor + publishStorefront), so
 * a vendor who unpublishes takes these pages down too; misses are 404.
 *
 * The buyer typed the address and notes, so they are shown back in full here.
 * Vendor contact PII (`Vendor.phone`, `Vendor.email`) is never selected; the
 * only contact route is the vendor's opted-in WhatsApp business number. The UTR
 * is read only as a boolean ("payment submitted") and never rendered.
 *
 * UPI pay: `UpiPayOptions` (client) leads with the generic `upi://` button on
 * Android and with per-app buttons (GPay / PhonePe / Paytm) on iPhone, where
 * `upi://` has no app chooser; plus copy-UPI-ID / copy-amount. The QR, for
 * scanning from a second phone, sits in a collapsed <details> under them; on a
 * phone, "Save QR to gallery" (PNG) covers apps that refuse a link to a personal
 * UPI ID and ask for a scanned QR instead; it sits with the other fallbacks under
 * "UPI app didn't open…". Only the vendor VPA and total reach it. Below the pay
 * button, "Payment done?" is `PaidClaimForm` — it never marks the order paid.
 *
 * Nothing here polls. `OrderRefresh` re-reads the order when the buyer comes
 * back to the tab and from its "Check for update" button; the hold deadline is
 * printed as a clock time, which stays true however long the page is open.
 * `OrderLinkActions` remembers the order on the device (token, bill number and
 * time only) and shares the order link.
 *
 * When the store has connected its own Razorpay or Cashfree account, "Pay online" is the
 * only option shown; the UPI intent/QR and "Payment done?" wait in `OnlinePayFlow`
 * until the gateway fails or the buyer asks for them after closing its window. `?pay=1`,
 * set by checkout, opens Razorpay on arrival. The buyer's own name and phone are handed to that button
 * only to prefill Razorpay Checkout. Razorpay
 * credentials are selected for presence checks only — never rendered or passed
 * to a client component.
 *
 * Menu orders ("Order from menu", lib/menu-orders.ts) have `drop = null`: no
 * drop title or fulfilment window; a pickup shows the vendor's
 * `menuPickupNote` instead of the drop's.
 *
 * WhatsApp: the store's opted-in number gets a wa.me link pre-filled with
 * the whole order (`formatWhatsAppOrderMessage`). `?wa=1` — set when the buyer
 * ticked "Also send my order to the store on WhatsApp" at checkout — puts that
 * link at the top as the next step. The buyer sends it from their own WhatsApp;
 * nothing is sent from our side. Where the buyer is stuck waiting on the store
 * (payment submitted, rejected, expired) the link moves into the status card;
 * without an opted-in number the copy never says "message the store".
 *
 * Once the order is over, "Order again" (lib/order-again.ts) fills the buyer's
 * saved cart with whatever from it the store sells today. Once it is handed
 * over, the buyer can rate it, once (lib/order-feedback.ts).
 */

const loadOrder = cache(async (slug: string, token: string) => {
  return prisma.transaction.findFirst({
    where: {
      orderToken: token,
      source: "STOREFRONT",
      vendor: {
        slug,
        isActive: true,
        settings: { is: { publishStorefront: true } }, ...notExpiredDemoWhere(),
      },
    },
    select: {
      vendorId: true,
      billNumber: true,
      createdAt: true,
      subtotalPaise: true,
      discountPaise: true,
      offerName: true,
      deliveryFeePaise: true,
      totalPaise: true,
      paymentMethod: true,
      paymentStatus: true,
      upiRef: true,
      paymentClaimedAt: true,
      paymentRejectedAt: true,
      paymentProofUrl: true,
      razorpayPaymentId: true,
      cashfreePaymentId: true,
      fulfilmentStatus: true,
      paymentIssue: true,
      cancelledBy: true,
      cancelReason: true,
      cancelRequestedAt: true,
      cancelRequestKeptAt: true,
      fulfilmentType: true,
      outForDeliveryAt: true,
      readyAt: true,
      buyerReceivedAt: true,
      isSample: true,
      feedback: { select: { rating: true } },
      deliveryAddress: true,
      fulfilAt: true,
      fulfilUntil: true,
      notes: true,
      customerName: true,
      customerPhone: true,
      orderItems: {
        select: { id: true, menuItemId: true, variantId: true, name: true, qty: true, totalPaise: true, isGift: true },
      },
      drop: {
        select: {
          title: true,
          fulfilmentStartsAt: true,
          fulfilmentEndsAt: true,
          pickupNote: true,
          closesAt: true,
        },
      },
      vendor: {
        select: {
          name: true,
          slug: true,
          isDemo: true,
          upiId: true,
          upiName: true,
          upiQrUrl: true,
          plan: true,
          planExpiresAt: true,
          trialEndsAt: true,
          settings: {
            select: {
              theme: true,
              whatsappNumber: true,
              acceptWhatsappOrders: true,
              whatsappCommunityUrl: true,
              fssaiNumber: true,
              menuPickupNote: true,
              ...ONLINE_CRED_SELECT,
            },
          },
        },
      },
    },
  });
});

export async function generateMetadata(
  props: {
    params: Promise<{ slug: string; token: string }>;
  }
): Promise<Metadata> {
  const params = await props.params;
  const order = await loadOrder(params.slug, params.token);
  return {
    title: order ? `Your order — ${order.vendor.name}` : `Not found — ${BRAND_NAME}`,
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

const TONE_CLASS: Record<StatusTone, string> = {
  success: "border-primary/25 bg-background",
  warning: "border-amber-500/40 bg-amber-500/10 text-amber-900",
  danger: "border-destructive/30 bg-destructive/10 text-destructive",
  neutral: "border-border/60 bg-background",
};

/** The round badge over the status heading. Each tone has its own icon, so colour is never the only signal. */
const TONE_BADGE: Record<StatusTone, string> = {
  success: "bg-primary text-primary-foreground",
  warning: "bg-amber-500/20 text-amber-800",
  danger: "bg-destructive/15 text-destructive",
  neutral: "bg-muted text-muted-foreground",
};

function ToneIcon({ tone }: { tone: StatusTone }) {
  const cls = "h-8 w-8";
  const Icon = tone === "success" ? Check : tone === "danger" ? XCircle : Clock;
  return (
    <span
      className={cn("inline-flex h-16 w-16 shrink-0 items-center justify-center rounded-full", TONE_BADGE[tone])}
      aria-hidden="true"
    >
      <Icon className={cls} strokeWidth={tone === "success" ? 2.5 : 2} />
    </span>
  );
}

type ProgressStep = { key: string; label: string; done: boolean };

/**
 * Placed → Paid → Confirmed → On the way (delivery) / Ready (pickup) → Collected /
 * Delivered (pay on delivery: no Paid step, payment happens at the last one; paid
 * online: no Confirmed step, being paid is what confirmed it). Static: each step is an icon plus
 * words ("Done" / "Now"), and the step the order is waiting on carries
 * `aria-current`. Colour only repeats what the words say.
 */
function OrderProgress({ steps }: { steps: ProgressStep[] }) {
  const firstOpen = steps.findIndex((s) => !s.done);
  const current = firstOpen === -1 ? steps.length - 1 : firstOpen;
  return (
    <ol
      aria-label="Order progress"
      className="flex gap-1 rounded-2xl border border-border/60 bg-background px-2 py-3 shadow-xs"
    >
      {steps.map((step, i) => {
        const isCurrent = i === current;
        const Icon = step.done ? Check : isCurrent ? CircleDot : Circle;
        return (
          <li
            key={step.key}
            aria-current={isCurrent ? "step" : undefined}
            className="flex min-w-0 flex-1 flex-col items-center gap-1 text-center"
          >
            <Icon
              className={cn("h-5 w-5 shrink-0", step.done || isCurrent ? "text-primary" : "text-muted-foreground")}
              aria-hidden="true"
            />
            <span
              className={cn(
                "text-xs leading-tight",
                isCurrent ? "font-bold text-foreground" : "font-semibold text-muted-foreground",
              )}
            >
              {step.label}
            </span>
            <span className="text-[11px] font-bold uppercase tracking-wide text-foreground">
              {step.done ? "Done" : isCurrent ? "Now" : <span className="sr-only">Not yet</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** One label / value line of the order details card. */
function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-3">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right font-semibold">{children}</dd>
    </div>
  );
}

const WA_BUTTON =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-green-600/40 bg-background px-4 text-sm font-bold text-green-800 shadow-xs hover:bg-green-600/5 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2";

export default async function StorefrontOrderPage(props: {
  params: Promise<{ slug: string; token: string }>;
  searchParams: Promise<{ wa?: string | string[]; pay?: string | string[] }>;
}) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const viaWhatsapp = searchParams.wa === "1";
  const order = await loadOrder(params.slug, params.token);
  if (!order) notFound();

  const now = new Date();
  const { vendor, drop } = order;
  const state = orderDisplayState(
    {
      fulfilmentStatus: order.fulfilmentStatus,
      paymentStatus: order.paymentStatus,
      paymentMethod: order.paymentMethod,
      upiRef: order.upiRef,
      paymentClaimedAt: order.paymentClaimedAt,
      createdAt: order.createdAt,
    },
    now,
  );
  // Handed to a rider and not yet delivered. Who the rider is stays with the seller.
  const onTheWay = order.fulfilmentType === "DELIVERY" && order.outForDeliveryAt !== null;
  // The seller tapped "Mark ready" on a pickup order (lib/drops-board.ts, stage Ready).
  const readyForPickup = order.fulfilmentType !== "DELIVERY" && order.readyAt !== null;
  const baseStatus = orderStatusLabel(state, order.fulfilmentStatus, {
    menuOrder: !drop,
    fulfilmentType: order.fulfilmentType,
    outForDelivery: onTheWay,
    readyForPickup,
  });
  // Who cancelled it, with their reason: the buyer (lib/buyer-cancel.ts) or the store (lib/seller-cancel.ts).
  // An older row (no cancelledBy) keeps the bare "Cancelled".
  const buyerCancelled = cancelledByBuyer(order);
  const status = buyerCancelled
    ? { ...baseStatus, label: "You cancelled this order", hint: buyerCancelReasonLabel(order.cancelReason) }
    : cancelledBySeller(order)
      ? { ...baseStatus, label: "The store cancelled this order", hint: sellerCancelBuyerLabel(order.cancelReason) }
      : baseStatus;
  const canCancel = !vendor.isDemo && buyerCanCancel(order, drop, now);
  const pickupNote = drop ? drop.pickupNote : (vendor.settings?.menuPickupNote ?? null);
  const slug = vendor.slug;
  const theme = storeThemeAttribute(vendor.settings?.theme);

  const awaitingUpi = state === "AWAITING_PAYMENT" && order.paymentMethod === "UPI";
  // The seller answered "Not received" to an earlier "I've paid" and nothing has changed since.
  const paymentRejected =
    order.paymentRejectedAt !== null &&
    order.paymentMethod === "UPI" &&
    (state === "AWAITING_PAYMENT" || state === "EXPIRED");
  // Payment screenshots need the private Blob store (lib/payment-proof.ts). Only
  // whether one exists reaches the page — never its URL.
  const proofUploads = paymentProofEnabled();
  const hasProof = order.paymentProofUrl !== null;
  // Claimed: the buyer can still add the reference or a screenshot to help the seller.
  const claimedUpi = state === "PAYMENT_SUBMITTED" && order.paymentMethod === "UPI";
  // One piece of evidence is enough: a screenshot already sent ends the asking.
  const canAddReference = claimedUpi && !order.upiRef && !hasProof;
  const canAddScreenshot = claimedUpi && proofUploads && !hasProof;
  const payeeName = vendor.upiName ?? vendor.name;
  const upiLink =
    awaitingUpi && vendor.upiId
      ? buildUpiDeepLink({
          upiId: vendor.upiId,
          name: payeeName,
          amountRupees: paiseToRupees(order.totalPaise),
          billRef: order.billNumber,
        })
      : null;
  const qrSrc = upiLink ? await qrSvgDataUrl(upiLink, 220) : "";
  // For "Save QR to gallery" (scan-from-gallery when the app refuses the link).
  // Not for demo stores: their QR is a sample and must not leave the page.
  const qrPng = upiLink && !order.vendor.isDemo ? await qrPngDataUrl(upiLink, 512) : "";
  const minsLeft = awaitingUpi ? holdMinutesLeft(order.createdAt, PENDING_HOLD_MINUTES, now) : 0;
  // A clock time, not a countdown: it stays right while the page sits open.
  const payBy = formatIstTime(new Date(order.createdAt.getTime() + PENDING_HOLD_MINUTES * 60_000));
  const gateway = awaitingUpi && minsLeft > 0 ? onlineGateway(vendor, vendor.settings, now) : null;
  const payOnline = gateway !== null;

  // The WhatsApp text is read later, so it keeps the date; the page says "Today" / "Tomorrow".
  // A menu order's window is the slot the buyer picked (lib/menu-slots.ts), if the store has slots.
  const fulfilmentWindow = drop
    ? formatFulfilmentWindow(drop.fulfilmentStartsAt, drop.fulfilmentEndsAt)
    : order.fulfilAt
      ? formatFulfilmentWindow(order.fulfilAt, order.fulfilUntil ?? order.fulfilAt)
      : null;
  const windowOnPage = drop
    ? formatWindowWithDay(drop.fulfilmentStartsAt, drop.fulfilmentEndsAt, now)
    : orderSlotLabel(order.fulfilAt, order.fulfilUntil, now);
  const waNumber = buyerWhatsappNumber(vendor.settings);
  const community = whatsappCommunityLink(vendor.settings?.whatsappCommunityUrl);
  const waLink = waNumber
    ? whatsappChatLink(
        waNumber,
        formatWhatsAppOrderMessage({
          vendorName: vendor.name,
          billNumber: order.billNumber,
          items: order.orderItems,
          discountPaise: order.discountPaise,
          offerName: order.offerName,
          deliveryFeePaise: order.deliveryFeePaise,
          totalPaise: order.totalPaise,
          paymentMethod: order.paymentMethod === "CASH" ? "CASH" : "UPI",
          fulfilmentType: order.fulfilmentType,
          deliveryAddress: order.deliveryAddress,
          dropTitle: drop?.title ?? null,
          fulfilmentWindow,
          customerName: order.customerName,
          notes: order.notes,
          orderUrl: `${appBaseUrl()}/s/${encodeURIComponent(slug)}/o/${encodeURIComponent(params.token)}`,
        }),
      )
    : null;
  // Chosen at checkout and still worth sending: lead with it.
  const waFirst = viaWhatsapp && !!waLink && order.fulfilmentStatus !== "CANCELLED";
  // Stuck waiting on the store: the way to reach it belongs next to the status.
  const waInStatus =
    !!waLink && !waFirst && (state === "PAYMENT_SUBMITTED" || state === "EXPIRED" || paymentRejected);

  const payOnDelivery = order.paymentMethod === "CASH";
  // Read as a boolean only; the payment id is never rendered.
  const paidOnline = order.razorpayPaymentId !== null || order.cashfreePaymentId !== null;
  const isPickup = order.fulfilmentType === "PICKUP";
  const confirmed = order.fulfilmentStatus === "CONFIRMED";
  const handedOver = order.fulfilmentStatus === "DELIVERED";
  const lastStep = handedOverLabel(order.fulfilmentType);
  const againPlan = orderIsOver(state, order.fulfilmentStatus)
    ? planOrderAgain(order.orderItems, await loadOrderableNow(order.vendorId, now))
    : null;
  const steps: ProgressStep[] | null =
    state === "CANCELLED" || state === "EXPIRED"
      ? null
      : [
          { key: "placed", label: "Placed", done: true },
          ...(payOnDelivery ? [] : [{ key: "paid", label: "Paid", done: order.paymentStatus === "PAID" }]),
          ...(paidOnline ? [] : [{ key: "confirmed", label: "Confirmed", done: confirmed || handedOver }]),
          order.fulfilmentType === "DELIVERY"
            ? { key: "on-the-way", label: "On the way", done: onTheWay || handedOver }
            : { key: "ready", label: "Ready", done: readyForPickup || handedOver },
          { key: "handed", label: payOnDelivery ? `${lastStep} · pay then` : lastStep, done: handedOver },
        ];
  const cancelLink = waNumber
    ? whatsappChatLink(waNumber, `Hi, I'd like to cancel my order ${order.billNumber}.`)
    : null;
  const liveOrder = state !== "CANCELLED" && state !== "EXPIRED" && !handedOver;
  // Phase 3: once the buyer can't cancel directly, they may ask the store, once (lib/cancel-request.ts).
  const canRequest = !vendor.isDemo && buyerCanRequestCancel(order, drop, liveOrder, now);
  const requestState = liveOrder ? cancelRequestState(order) : null;
  const askedLink = waNumber
    ? whatsappChatLink(waNumber, `Hi, I asked to cancel my order ${order.billNumber}.`)
    : null;
  const storeHref = `/s/${slug}`;

  const payHeading = (
    <div className="space-y-1">
      <h2 id="pay-heading" className="font-display text-2xl font-bold text-awaaz-charcoal">
        Pay {formatINR(order.totalPaise)}
      </h2>
      <p className="text-sm text-muted-foreground">
        to {payeeName} · ref <span className="font-mono">{order.billNumber}</span>
      </p>
    </div>
  );
  // What a buyer can do without Razorpay. With Razorpay it stays hidden until Razorpay fails.
  const directPay = upiLink ? (
    <>
      <UpiPayOptions
        upiLink={upiLink}
        upiId={vendor.upiId ?? ""}
        amountPaise={order.totalPaise}
        genericLabel={`Pay ${formatINR(order.totalPaise)} with a UPI app`}
        emphasis={payOnline ? "secondary" : "primary"}
        foldFallback
      >
        {qrPng ? (
          <div className="space-y-1.5 sm:hidden">
            <SaveQrButton pngDataUrl={qrPng} fileName={`upi-${order.billNumber}`} />
            <p className="text-sm text-muted-foreground">
              Then use &ldquo;Scan from gallery&rdquo; in your UPI app.
            </p>
          </div>
        ) : null}
      </UpiPayOptions>
      <details className="group overflow-hidden rounded-xl border border-dashed border-border text-left">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm font-semibold text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary [&::-webkit-details-marker]:hidden">
          <QrCode className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <span className="flex-1">Paying from another phone? Show QR</span>
          <ChevronDown
            className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </summary>
        <div className="border-t border-border/50 px-3 py-4 text-center">
          <div className="mx-auto w-fit rounded-2xl bg-white p-3 shadow-md ring-1 ring-border/60">
            <UpiQrImage
              src={qrSrc}
              alt={`UPI QR code to pay ${formatINR(order.totalPaise)} to ${payeeName}`}
              size={220}
              sample={order.vendor.isDemo}
            />
          </div>
          <p className="mt-3 text-xs text-muted-foreground">Scan it with the phone you pay from.</p>
        </div>
      </details>
      {vendor.upiQrUrl && !order.vendor.isDemo ? (
        <StoreOwnUpiQr url={vendor.upiQrUrl} payeeName={payeeName} amountText={formatINR(order.totalPaise)} />
      ) : null}
    </>
  ) : waLink ? (
    <p className="text-sm text-muted-foreground">
      The store hasn&apos;t added a UPI ID yet — message them to pay.
    </p>
  ) : null;
  // A claim needs a payment to be about: one the buyer could make here or by messaging
  // the store, or an earlier one the seller answered "Not received".
  const claimSection =
    directPay || paymentRejected ? (
      <section aria-labelledby="claim-heading" className="space-y-3 border-t border-border/50 p-4 sm:p-6">
        <h2 id="claim-heading" className="font-display text-lg font-bold text-awaaz-charcoal">
          Payment done?
        </h2>
        <PaidClaimForm
          slug={slug}
          token={params.token}
          requireReference={paymentRejected}
          askScreenshot={proofUploads}
        />
      </section>
    ) : null;
  // "I've received my order": a confirmed delivery that isn't waiting on an
  // upfront payment. Pickups are handed over in person.
  const liveDelivery = order.fulfilmentType === "DELIVERY" && confirmed;
  const canSayReceived = liveDelivery && !order.buyerReceivedAt && state !== "AWAITING_PAYMENT";
  const saidReceived = liveDelivery && order.buyerReceivedAt !== null;

  return (
    <div data-theme={theme} className="min-h-screen bg-awaaz-cream/40">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-3 focus:text-sm focus:font-semibold focus:text-primary-foreground"
      >
        Skip to order
      </a>

      <header className="border-b border-border/50 bg-linear-to-b from-primary/15 to-background">
        <div className="mx-auto max-w-xl px-4 pb-6 pt-8 sm:px-6">
          <Link
            href={storeHref}
            className="-ml-2 inline-flex min-h-11 items-center gap-2 rounded-xl px-2 text-sm font-semibold text-primary hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back to {vendor.name}
          </Link>
          <h1 className="mt-1 font-display text-2xl font-bold text-awaaz-charcoal">Your order</h1>
          <p className="mt-1 font-mono text-sm text-muted-foreground">
            {order.billNumber} · {formatIstDate(order.createdAt)} {formatIstTime(order.createdAt)}
          </p>
        </div>
      </header>

      <main id="main" className="mx-auto max-w-xl space-y-5 px-4 py-6 sm:px-6">
        <section
          aria-labelledby="status-heading"
          className={cn(
            "flex flex-col items-center gap-3 rounded-2xl border px-4 py-6 text-center shadow-xs",
            TONE_CLASS[status.tone],
          )}
        >
          <ToneIcon tone={status.tone} />
          <div className="w-full min-w-0 space-y-1.5">
            <h2 id="status-heading" className="font-display text-2xl font-bold leading-tight">
              {status.label}
            </h2>
            {status.hint ? <p className="text-sm">{status.hint}</p> : null}
            {requestState === "kept" ? (
              <p className="text-sm text-muted-foreground">The store is keeping your order</p>
            ) : null}
            {state === "PAYMENT_SUBMITTED" ? (
              <p className="text-sm">
                The store checks its UPI app, then confirms here.
                {hasProof ? " Your screenshot is with the store." : ""}
              </p>
            ) : null}
            {awaitingUpi && minsLeft > 0 ? (
              <p className="text-sm font-semibold">
                {drop ? `Pay by ${payBy} to keep your items.` : `Pay by ${payBy} to confirm your order.`}
              </p>
            ) : null}
            {paymentRejected ? (
              <p className="text-sm font-semibold">
                The store couldn&apos;t find your payment. Check your UPI app
                {awaitingUpi
                  ? ". If the money left your account, enter the UPI reference below."
                  : waLink
                    ? ". If the money left your account, message the store with the UPI reference."
                    : ". If the money left your account, keep the UPI reference from your payment app — the seller will need it."}
              </p>
            ) : null}
            {state === "EXPIRED" && order.paymentMethod === "UPI" && !paymentRejected ? (
              <p className="text-sm">
                {waLink
                  ? "If you already paid, message the store with your UPI reference."
                  : "If you already paid, keep the UPI reference from your payment app — the seller will need it."}
              </p>
            ) : null}
            {confirmed && (windowOnPage || (isPickup && pickupNote)) ? (
              <p className="text-sm font-semibold">
                {isPickup ? "Pickup" : "Delivery"}
                {windowOnPage ? ` · ${windowOnPage}` : ""}
                {isPickup && pickupNote ? ` · ${pickupNote}` : ""}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-center gap-2 pt-2 empty:hidden">
              {state === "EXPIRED" || state === "CANCELLED" ? (
                <Link
                  href={storeHref}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground shadow-xs hover:bg-primary/90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                >
                  <ShoppingBag className="h-4 w-4" aria-hidden="true" />
                  Order again
                </Link>
              ) : null}
              {waInStatus && waLink ? (
                <a href={waLink} target="_blank" rel="noopener noreferrer" className={WA_BUTTON}>
                  <MessageCircle className="h-5 w-5" aria-hidden="true" />
                  Message the store on WhatsApp
                </a>
              ) : null}
            </div>
            <OrderRefresh
              auto={!handedOver && state !== "CANCELLED"}
              checkedAt={formatIstTime(now)}
              className="justify-center pt-2"
            />
          </div>
        </section>

        {canSayReceived ? (
          <BuyerReceivedButton slug={slug} token={params.token} />
        ) : saidReceived ? (
          <p role="status" className="text-center text-sm font-semibold">
            Thanks — the store knows you got it.
          </p>
        ) : null}

        {order.feedback ? (
          <p role="status" className="text-center text-sm font-semibold">
            Thanks for your feedback. You rated this {order.feedback.rating} of 5 ·{" "}
            {RATING_WORDS[order.feedback.rating - 1]}.
          </p>
        ) : handedOver && !order.isSample ? (
          <OrderFeedbackForm slug={slug} token={params.token} vendorName={vendor.name} />
        ) : null}

        {againPlan ? <OrderAgainButton slug={slug} plan={againPlan} billNumber={order.billNumber} /> : null}

        {/* While payment is due the next step is the pay button, right below. */}
        {steps && !awaitingUpi ? <OrderProgress steps={steps} /> : null}

        {waFirst && waLink ? (
          <section
            aria-labelledby="wa-heading"
            className="space-y-3 rounded-2xl border border-green-600/30 bg-green-600/5 p-4 text-center sm:p-6"
          >
            <h2 id="wa-heading" className="font-display text-xl font-bold text-awaaz-charcoal">
              Send your order on WhatsApp
            </h2>
            <p className="text-sm text-muted-foreground">
              Your order is saved. Send it to {vendor.name} on WhatsApp. They&apos;ll reply there.
              {awaitingUpi ? " Then come back here to pay." : ""}
            </p>
            <a
              href={waLink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-green-700 px-6 text-base font-bold text-white shadow-md hover:bg-green-800 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-green-700 focus-visible:ring-offset-2"
            >
              <MessageCircle className="h-5 w-5" aria-hidden="true" />
              Send order on WhatsApp
            </a>
          </section>
        ) : null}

        {awaitingUpi ? (
          <div className="rounded-2xl border border-primary/25 bg-background text-center shadow-xs">
            {payOnline ? (
              <OnlinePayFlow
                gateway={gateway}
                slug={slug}
                token={params.token}
                amountLabel={formatINR(order.totalPaise)}
                prefillName={order.customerName}
                prefillContact={order.customerPhone}
                fallback={upiLink ? "upi" : waLink ? "message" : null}
                startOpen={paymentRejected}
                autoStart={searchParams[PAY_NOW_PARAM] === "1" && !viaWhatsapp && !paymentRejected}
                heading={payHeading}
                directPay={directPay}
                claim={claimSection}
              />
            ) : (
              <>
                <section aria-labelledby="pay-heading" className="space-y-4 p-4 sm:p-6">
                  {payHeading}
                  {directPay ?? (
                    <p className="text-sm text-muted-foreground">
                      The store hasn&apos;t added a UPI ID yet, so it can&apos;t take a UPI payment here.
                    </p>
                  )}
                </section>
                {claimSection}
              </>
            )}
          </div>
        ) : null}

        {canCancel ? <BuyerCancelButton slug={slug} token={params.token} /> : null}

        {canRequest ? <BuyerCancelButton slug={slug} token={params.token} mode="request" /> : null}

        {requestState === "asked" && !vendor.isDemo ? (
          <div className="space-y-1 rounded-2xl border border-border/60 bg-background p-4 text-center text-sm shadow-xs">
            <p className="font-semibold">You asked the store to cancel this order</p>
            <p className="text-muted-foreground">They&apos;ll let you know. If you paid, they&apos;ll refund you.</p>
            {askedLink ? (
              <a
                href={askedLink}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center font-semibold text-primary underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary"
              >
                Message the store
              </a>
            ) : null}
          </div>
        ) : null}

        {!canCancel && !canRequest && requestState !== "asked" && waLink && !waFirst && !vendor.isDemo && liveOrder ? (
          <p className="text-center text-sm text-muted-foreground">
            Need to cancel?{" "}
            <a
              href={cancelLink ?? waLink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center font-semibold text-primary underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary"
            >
              Message the store
            </a>
          </p>
        ) : null}

        {canAddReference || canAddScreenshot ? (
          <section
            aria-labelledby="add-ref-heading"
            className="space-y-3 rounded-2xl border border-border/60 bg-background p-4 shadow-xs sm:p-6"
          >
            <h2 id="add-ref-heading" className="text-base font-bold text-awaaz-charcoal">
              Help the store find your payment
            </h2>
            <PaidClaimForm
              slug={slug}
              token={params.token}
              claimed
              askReference={canAddReference}
              askScreenshot={canAddScreenshot}
            />
          </section>
        ) : null}

        <section
          aria-labelledby="items-heading"
          className="rounded-2xl border border-border/60 bg-background shadow-xs"
        >
          <h2
            id="items-heading"
            className="flex items-center gap-2 border-b border-border/50 px-4 py-3 font-display text-base font-bold"
          >
            <ShoppingBag className="h-4 w-4 text-primary" aria-hidden="true" />
            {drop?.title ?? "Items"}
          </h2>
          <ul className="divide-y divide-border/50 px-4">
            {order.orderItems.map((i) => (
              <li key={i.id} className="flex justify-between gap-3 py-2.5 text-sm">
                <span>
                  {i.qty} × {i.name}
                </span>
                <span className="font-mono tabular-nums">{i.isGift ? "Free" : formatINR(i.totalPaise)}</span>
              </li>
            ))}
          </ul>
          <dl className="space-y-1 border-t border-border/50 px-4 py-3 text-sm">
            {order.deliveryFeePaise > 0 || order.discountPaise > 0 ? (
              <div className="flex justify-between">
                <dt>Items</dt>
                <dd className="font-mono tabular-nums">{formatINR(order.subtotalPaise)}</dd>
              </div>
            ) : null}
            {order.discountPaise > 0 ? (
              <div className="flex justify-between gap-3 font-semibold text-primary">
                <dt className="min-w-0 break-words">{discountLabel(order.offerName)}</dt>
                <dd className="shrink-0 font-mono tabular-nums">−{formatINR(order.discountPaise)}</dd>
              </div>
            ) : null}
            {order.deliveryFeePaise > 0 ? (
              <div className="flex justify-between">
                <dt>Delivery fee</dt>
                <dd className="font-mono tabular-nums">{formatINR(order.deliveryFeePaise)}</dd>
              </div>
            ) : null}
            <div className="flex justify-between text-base font-bold">
              <dt>Total</dt>
              <dd className="font-mono tabular-nums">{formatINR(order.totalPaise)}</dd>
            </div>
          </dl>
        </section>

        <section
          aria-labelledby="fulfil-heading"
          className="rounded-2xl border border-border/60 bg-background text-sm shadow-xs"
        >
          <h2
            id="fulfil-heading"
            className="flex items-center gap-2 border-b border-border/50 px-4 py-3 font-display text-base font-bold"
          >
            <MapPin className="h-4 w-4 text-primary" aria-hidden="true" />
            {order.fulfilmentType === "DELIVERY" ? "Delivery" : "Pickup"}
          </h2>
          <dl className="divide-y divide-border/50 px-4">
            <DetailRow label="Order">
              <span className="font-mono">{order.billNumber}</span>
            </DetailRow>
            {windowOnPage ? <DetailRow label="When">{windowOnPage}</DetailRow> : null}
            {order.fulfilmentType === "DELIVERY" && order.deliveryAddress ? (
              <DetailRow label="Where">
                <span className="whitespace-pre-line font-normal">{order.deliveryAddress}</span>
              </DetailRow>
            ) : null}
            {order.fulfilmentType === "PICKUP" && pickupNote ? (
              <DetailRow label="Where">
                <span className="font-normal">{pickupNote}</span>
              </DetailRow>
            ) : null}
            <DetailRow label="Payment">
              {payOnDelivery ? payOnDeliveryLabel(order.fulfilmentType) : paidOnline ? "Paid online" : "UPI"}
            </DetailRow>
            {order.notes ? (
              <DetailRow label="Your note">
                <span className="font-normal">{order.notes}</span>
              </DetailRow>
            ) : null}
          </dl>
        </section>

        <OtherCartsNotice slug={slug} vendorName={vendor.name} />

        {waLink && !waFirst && !waInStatus ? (
          <a
            href={waLink}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(WA_BUTTON, "min-h-14 w-full rounded-2xl px-6 text-base")}
          >
            <MessageCircle className="h-5 w-5" aria-hidden="true" />
            Message the store on WhatsApp
          </a>
        ) : null}

        <OrderLinkActions
          slug={slug}
          token={params.token}
          billNumber={order.billNumber}
          createdAt={order.createdAt.toISOString()}
          vendorName={vendor.name}
        />

        {/* The seller's own group or channel (lib/whatsapp-community.ts): the buyer joins it themselves. */}
        {community ? (
          <section
            aria-labelledby="community-heading"
            className="space-y-3 rounded-2xl border border-border bg-background p-4 text-center sm:p-6"
          >
            <h2 id="community-heading" className="font-display text-lg font-bold text-awaaz-charcoal">
              Hear about {vendor.name}&apos;s next orders
            </h2>
            <p className="text-sm text-muted-foreground">
              {community.kind === "group"
                ? "Join their WhatsApp group for updates and offers."
                : "Follow their WhatsApp channel for updates and offers."}
            </p>
            <a
              href={community.href}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(WA_BUTTON, "w-full")}
            >
              {community.kind === "group" ? (
                <UsersRound className="h-5 w-5" aria-hidden="true" />
              ) : (
                <Megaphone className="h-5 w-5" aria-hidden="true" />
              )}
              {whatsappCommunityLabel(community.kind)}
            </a>
          </section>
        ) : null}

        {/* After an order is the moment a buyer wants the store one tap away (lib/store-app.ts). */}
        {vendor.isDemo ? null : <StoreInstall slug={vendor.slug} storeName={vendor.name} />}
      </main>

      <footer className="space-y-2 px-4 pb-10 pt-2 text-center text-xs text-muted-foreground">
        {vendor.settings?.fssaiNumber ? <p>FSSAI Lic. No. {vendor.settings.fssaiNumber}</p> : null}
        <SoldByNotice storeName={vendor.name} />
        <PoweredByFooter slug={vendor.slug} isDemo={vendor.isDemo} />
      </footer>
    </div>
  );
}
