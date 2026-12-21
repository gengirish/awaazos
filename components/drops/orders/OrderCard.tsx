"use client";

import {
  AlertTriangle,
  Ban,
  Bike,
  CalendarClock,
  ChefHat,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  ImageIcon,
  IndianRupee,
  LayoutGrid,
  Loader2,
  MoreHorizontal,
  Package,
  PackageCheck,
  Phone,
  Send,
  ShoppingBag,
  Star,
  Undo2,
  XCircle,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useState, type ReactNode } from "react";

import { BuyerWhatsAppLinks } from "@/components/drops/orders/BuyerWhatsAppLinks";
import { RiderHandoffButton } from "@/components/drops/orders/RiderHandoffButton";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Notice } from "@/components/ui/notice";
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog";
import type { DeliveryRider } from "@/lib/delivery-riders";
import { buyerCancelReasonLabel } from "@/lib/buyer-cancel";
import { formatINR } from "@/lib/currency";
import { discountLabel } from "@/lib/offers";
import { RATING_WORDS } from "@/lib/order-feedback";
import { photoThumbUrl } from "@/lib/order-line-product";
import { onlineGatewayName } from "@/lib/online-gateway";
import { REFUND_MANAGER_ONLY, refundFailedMessage, refundTerms } from "@/lib/payment-issue";
import {
  balanceDuePaise,
  availableOrderActions,
  boardFilterLabel,
  fixStatusActions,
  markPaidNeedsConfirm,
  orderProgressSteps,
  orderStatusLine,
  paymentBadge,
  primaryOrderAction,
  type BoardOrder,
  type BoardOrderItem,
  type FixStatusAction,
  type OrderAction,
  type OrderProgressStep,
  type OrderStatusKind,
  type PaymentBadgeKind,
} from "@/lib/drops-board";
import type { StoreKind } from "@/lib/store-vocabulary";
import { formatIstDate, formatIstDayLabel, formatIstTime, utcToIstParts } from "@/lib/drops-time";
import { orderSlotLabel } from "@/lib/menu-slots";
import { cn } from "@/lib/utils";

/**
 * Where an order came from: the everyday menu (label = "Menu order" / "Everyday order"
 * from the store vocabulary), or a drop (label = its title, may be empty).
 */
export type OrderSource = { kind: "menu" | "drop"; label: string };

// Only a flagged Razorpay payment shows it, so it stays out of the board's first load (perf budget).
const PaymentIssueNotice = dynamic(() =>
  import("@/components/drops/orders/PaymentIssueNotice").then((m) => m.PaymentIssueNotice),
);

/** `riderName` goes with "dispatch"; `refund: "manual"` is "Cancel anyway, I'll refund from <gateway>". */
export type OrderActionOpts = { riderName?: string; refund?: "razorpay" | "manual" };
/** `refundFailed` is why Razorpay didn't take a refund: the card shows it beside the way out. */
export type OrderActionResult = { ok: boolean; refundFailed?: string };

/**
 * First line of a card on a mixed board: a filled pill in the source's own colour
 * (purple pre-order, blue everyday: neither is a status colour), with an icon and
 * words, so colour is never the only sign. White on either fill is above 5:1, in
 * light and dark mode alike.
 */
function SourceTag({ source }: { source: OrderSource }) {
  const isDrop = source.kind === "drop";
  const title = source.label.trim();
  return (
    <p
      className={cn(
        "mb-1 inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold text-white",
        isDrop ? "bg-brand-purple" : "bg-brand-blue",
      )}
    >
      {isDrop ? (
        <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden />
      ) : (
        <LayoutGrid className="h-3.5 w-3.5 shrink-0" aria-hidden />
      )}
      <span className="sr-only">From: </span>
      {isDrop ? (
        <span className="min-w-0 truncate">
          Pre-order
          {title && <span className="font-medium"> · {title}</span>}
        </span>
      ) : (
        <span className="min-w-0 truncate">{source.label}</span>
      )}
    </p>
  );
}

type Props = {
  order: BoardOrder;
  vendorName: string;
  /** Saved delivery riders: one "Send to <name>" link each on a delivery order. */
  riders?: DeliveryRider[];
  /** Stored drop status is FROZEN / FULFILLED: confirm & cancel are locked. */
  frozen: boolean;
  /** Shown on the card while the list mixes menu and drop orders. */
  source?: OrderSource;
  isNew: boolean;
  pendingAction: OrderAction | null;
  /** `riderName` goes with "dispatch" when the order was sent to a saved rider. */
  onAction: (orderId: string, action: OrderAction, opts?: OrderActionOpts) => Promise<OrderActionResult>;
  /** MANAGER and up: money going back through Razorpay is theirs to send. */
  canRefund?: boolean;
  /** Offer a selection checkbox (the order has at least one bulk action). */
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (orderId: string) => void;
  /** A bulk run is in progress: the card's own buttons wait. */
  locked?: boolean;
  /** What the store sells (`storeKind`): an accepted order is "Being made" or "Being packed". */
  storeKind?: StoreKind;
};

const BADGE_STYLE: Record<PaymentBadgeKind, string> = {
  paid: "border-success/40 bg-success/10 text-foreground",
  due: "border-destructive/50 bg-destructive/10 text-foreground",
  check: "border-amber-500/60 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-100",
  cash: "border-border bg-secondary text-secondary-foreground",
  unpaid: "border-amber-500/60 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-100",
};

/** The status pill: neutral, except the ones that need the seller now and the ones that are over. */
const STATUS_STYLE: Partial<Record<OrderStatusKind, string>> = {
  check_payment: "border-amber-500/60 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-100",
  to_accept: "border-primary/50 bg-primary/5 text-foreground",
  cancelled: "border-destructive/40 bg-destructive/10 text-foreground",
  lapsed: "border-border bg-muted text-muted-foreground",
  waiting_online: "border-border bg-muted text-muted-foreground",
};

function StatusIcon({ kind, storeKind }: { kind: OrderStatusKind; storeKind: StoreKind }) {
  const cls = "h-4 w-4 shrink-0";
  switch (kind) {
    case "waiting_online":
    case "to_accept":
      return <Clock className={cls} aria-hidden />;
    case "check_payment":
      return <AlertTriangle className={cls} aria-hidden />;
    case "preparing":
      return storeKind === "goods" ? <Package className={cls} aria-hidden /> : <ChefHat className={cls} aria-hidden />;
    case "ready":
      return <PackageCheck className={cls} aria-hidden />;
    case "on_the_way":
      return <Bike className={cls} aria-hidden />;
    case "handed_over":
      return <CheckCircle2 className={cls} aria-hidden />;
    case "cancelled":
    case "lapsed":
      return <XCircle className={cls} aria-hidden />;
  }
}

/**
 * Accepted · Ready · Picked up (or On the way · Delivered): each step an icon plus
 * its word, the next one marked for screen readers too, so colour only repeats it.
 * Payment is not a step: the badge above says it.
 */
function ProgressRow({ steps }: { steps: OrderProgressStep[] }) {
  const current = steps.findIndex((s) => !s.done);
  return (
    <ol aria-label="Progress" className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
      {steps.map((step, i) => {
        const isCurrent = i === current;
        return (
          <li
            key={step.key}
            aria-current={isCurrent ? "step" : undefined}
            className="inline-flex items-center gap-1"
          >
            {i > 0 && <span className="h-px w-3 bg-border" aria-hidden />}
            {/* A tick when done; a ring otherwise, filled in the middle for the next step. */}
            {step.done ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden />
            ) : (
              <span
                className={cn(
                  "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border-2",
                  isCurrent ? "border-primary" : "border-muted-foreground/60",
                )}
                aria-hidden
              >
                {isCurrent && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
              </span>
            )}
            <span className={step.done || isCurrent ? "font-semibold text-foreground" : "text-muted-foreground"}>
              {step.label}
            </span>
            <span className="sr-only">{step.done ? ", done" : isCurrent ? ", next" : ", not yet"}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** "7:58 pm" for an order from today (IST), "Wed, 28 Oct · 7:58 pm" for an older one. */
function placedLabel(d: Date): string {
  const today = utcToIstParts(new Date()).ymd === utcToIstParts(d).ymd;
  return today ? formatIstTime(d) : `${formatIstDayLabel(d)} · ${formatIstTime(d)}`;
}

function BadgeIcon({ kind }: { kind: PaymentBadgeKind }) {
  const cls = "h-4 w-4 shrink-0";
  switch (kind) {
    case "paid":
      return <CheckCircle2 className={cls} aria-hidden />;
    case "due":
    case "check":
      return <AlertTriangle className={cls} aria-hidden />;
    case "unpaid":
      return <Clock className={cls} aria-hidden />;
    case "cash":
      return <IndianRupee className={cls} aria-hidden />;
  }
}

// The item sheet (with next/image) loads on the first tap of an item line, not with the board.
const OrderItemSheet = dynamic(
  () => import("@/components/drops/orders/OrderItemSheet").then((m) => m.OrderItemSheet),
  { ssr: false },
);

/** A line's product photo, small; its emoji, or an empty tile, without one. Decorative: the name is beside it. */
function ItemThumb({ item }: { item: BoardOrderItem }) {
  const url = item.product?.photoUrl ?? null;
  if (url) {
    return (
      // A plain <img> of the optimizer's small copy: next/image would add to the board's first load.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={photoThumbUrl(url)}
        alt=""
        width={40}
        height={40}
        loading="lazy"
        decoding="async"
        className="h-10 w-10 shrink-0 rounded-md border bg-muted object-cover"
      />
    );
  }
  return (
    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border bg-muted text-lg leading-none" aria-hidden>
      {item.product?.emoji ?? <Package className="h-4 w-4 text-muted-foreground" />}
    </span>
  );
}

export function OrderCard({
  order,
  vendorName,
  riders = [],
  frozen,
  source,
  isNew,
  pendingAction,
  onAction,
  canRefund = false,
  selectable = false,
  selected = false,
  onToggleSelect,
  locked = false,
  storeKind = "food",
}: Props) {
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmPaid, setConfirmPaid] = useState(false);
  const [refundFailed, setRefundFailed] = useState<string | null>(null);
  // "Fix status": the corrective action waiting for its confirm. Kept after close
  // so the dialog's words don't change while it animates out.
  const [fixing, setFixing] = useState<FixStatusAction>("unready");
  const [fixOpen, setFixOpen] = useState(false);
  // The card's "⋯": a bottom sheet on phones (the dialog this card already loads
  // for Cancel), so the board's first load carries no menu library.
  const [moreOpen, setMoreOpen] = useState(false);
  // The item line opened to see its product photo (OrderItemSheet).
  const [viewingItem, setViewingItem] = useState<BoardOrderItem | null>(null);
  const [itemOpen, setItemOpen] = useState(false);
  // Orders past New are a two-line summary (with their next step) until she
  // opens them, so a long Preparing / Done list stays scannable.
  // Per card and on this device only.
  const [open, setOpen] = useState(false);
  const collapsible = order.bucket !== "new";
  // A Razorpay store's new order, not paid yet: nothing to do but wait (or cancel it).
  const awaitingOnline = order.bucket === "awaiting_online";
  const expanded = !collapsible || open;
  const busy = pendingAction !== null || locked;
  const customerLabel = order.customerName?.trim() || "Customer";
  const fs = order.fulfilmentStatus;
  const unpaid = order.paymentStatus !== "PAID";
  const isPickup = order.fulfilmentType === "PICKUP";
  const created = new Date(order.createdAt);
  const titleId = `order-${order.id}-title`;
  const detailsId = `order-${order.id}-details`;
  const itemCount = order.items.reduce((sum, it) => sum + it.qty, 0);
  const balanceDue = balanceDuePaise(order);
  // When it's wanted: the slot a menu order picked (lib/menu-slots.ts). Drop orders show the drop's window above the board.
  const slotLabel = orderSlotLabel(order.fulfilAt, order.fulfilUntil, new Date());
  const isMenuOrder = order.dropId === null;
  const firstItem = order.items[0];
  // Every card says where the order is first, then where its money stands.
  const status = orderStatusLine(order, storeKind);
  const cancelReasonLabel = buyerCancelReasonLabel(order.cancelReason);
  const badge = paymentBadge(order);
  const progress = orderProgressSteps(order);
  // These statuses already say pickup or delivery, so the folded line doesn't repeat it.
  const statusSaysHandover = status.kind === "ready" || status.kind === "on_the_way" || status.kind === "handed_over";

  const actions = availableOrderActions(order, frozen);
  const canConfirm = actions.has("confirm");
  const canMarkPaid = actions.has("mark_paid");
  const canRejectPayment = actions.has("reject_payment");
  const canDispatch = actions.has("dispatch");
  const canDeliver = actions.has("deliver");
  const outAt = order.outForDeliveryAt ? new Date(order.outForDeliveryAt) : null;
  const outForDelivery = outAt !== null && (fs === "PLACED" || fs === "CONFIRMED");
  const readyAt = order.readyAt ? new Date(order.readyAt) : null;
  // When it got there, on the open card's status pill.
  const statusSince =
    status.kind === "ready" && readyAt
      ? `since ${formatIstTime(readyAt)}`
      : status.kind === "on_the_way" && outAt
        ? `left ${formatIstTime(outAt)}`
        : null;
  // The buyer tapped "I've received my order" and it still waits on the seller (unpaid).
  const receivedAt = order.buyerReceivedAt ? new Date(order.buyerReceivedAt) : null;
  const buyerSaysReceived = receivedAt !== null && (fs === "PLACED" || fs === "CONFIRMED");
  // Cancelling this one sends money back through Razorpay, so it isn't a cashier's to do.
  const refundsOnline = order.refundableOnline === true;
  const canCancel = actions.has("cancel") && (!refundsOnline || canRefund);
  const lateIssue = order.paymentIssue === "paid_late_oversold";
  // A cashier can't send money back, so the sheet says who can instead of offering Cancel.
  const cancelNeedsManager = refundsOnline && actions.has("cancel") && !canCancel;
  const canMarkReady = actions.has("mark_ready");
  // Mistake fixes, per order only (never bulk, never the big button).
  const fixes = fixStatusActions(order, frozen);

  // Buttons are verbs, so they never read like a status.
  const deliverVerb = isPickup ? "Mark picked up" : "Mark delivered";
  const deliverLabel =
    order.paymentMethod === "CASH" && unpaid ? `${deliverVerb} · ${formatINR(order.totalPaise)} collected` : deliverVerb;

  // One big button per order: its stage's next step (`primaryOrderAction`).
  // Everything else is in the card's "⋯" menu.
  const primary = primaryOrderAction(order, frozen);
  // "Not received" answers the same question as "Payment received", so it sits beside it.
  const pairedReject = primary === "mark_paid" && canRejectPayment;

  const run = (action: OrderAction) => {
    // Money: without a buyer's claim on the card there is nothing to check a stray tap against.
    if (action === "mark_paid" && markPaidNeedsConfirm(order)) setConfirmPaid(true);
    else void onAction(order.id, action);
  };

  const claimWaiting = order.displayState === "PAYMENT_SUBMITTED";
  const BUTTONS: { action: OrderAction; show: boolean; label: string; icon: ReactNode }[] = [
    { action: "confirm", show: canConfirm, label: "Accept order", icon: <CheckCircle2 aria-hidden /> },
    {
      action: "mark_paid",
      show: canMarkPaid,
      // Answering the buyer's claim; being paid accepts a new order too (`markOrderPaid`).
      label: claimWaiting ? "Yes, received" : "Mark paid",
      icon: <IndianRupee aria-hidden />,
    },
    { action: "reject_payment", show: canRejectPayment, label: "Not received", icon: <XCircle aria-hidden /> },
    { action: "mark_ready", show: canMarkReady, label: "Mark ready", icon: <PackageCheck aria-hidden /> },
    { action: "dispatch", show: canDispatch, label: "Mark out for delivery", icon: <Send aria-hidden /> },
    {
      action: "deliver",
      show: canDeliver,
      label: deliverLabel,
      icon: isPickup ? <ShoppingBag aria-hidden /> : <Bike aria-hidden />,
    },
  ];
  const shown = BUTTONS.filter((b) => b.show);
  // On the card: the primary, and "Not received" beside "Yes, received". The rest go in the menu.
  const onCard = (a: OrderAction) => a === primary || (pairedReject && a === "reject_payment");
  const cardButtons = shown.filter((b) => onCard(b.action)).sort((a) => (a.action === primary ? -1 : 1));
  const menuButtons = shown.filter((b) => !onCard(b.action));
  const primaryButton = shown.find((b) => b.action === primary) ?? null;
  const hasMenu = menuButtons.length > 0 || fixes.length > 0 || (canCancel && !lateIssue) || cancelNeedsManager;

  // Each fix's menu label and its confirm (title, then what happens). The labels say
  // "Undo …" so none of them reads like a status ("Not paid yet" is the badge's).
  const FIX_COPY: Record<FixStatusAction, [label: string, title: string, description: string]> = {
    unready: [
      outForDelivery ? "Undo out for delivery" : "Undo ready",
      `Move it back to ${boardFilterLabel("preparing", storeKind)}?`,
      "Its customer page says so too.",
    ],
    undeliver: [
      isPickup ? "Undo picked up" : "Undo delivered",
      `Move it back to ${boardFilterLabel("ready", storeKind)}?`,
      "Payment stays as it is.",
    ],
    mark_unpaid: ["Undo paid", "Mark it not paid?", "It comes off your sales."],
    uncancel: [
      "Reopen order",
      "Reopen this order?",
      order.paymentStatus === "REFUNDED"
        ? "It comes back accepted and paid, if still in stock. Refunded the buyer? Tap Undo paid after."
        : "It comes back accepted, if still in stock.",
    ],
  };

  const btn = ({ action, label, icon }: (typeof BUTTONS)[number]) => {
    const isPrimary = action === primary;
    return (
      <Button
        key={action}
        type="button"
        variant={isPrimary ? "default" : "outline"}
        className={cn(
          "flex-1 text-sm",
          isPrimary ? "min-h-12 font-semibold" : "min-h-11 font-medium",
          // The next step gets the full row, unless it shares it with "Not received".
          isPrimary && !pairedReject ? "basis-full" : "basis-[45%]",
          pairedReject && action === "reject_payment" && "min-h-12",
        )}
        disabled={busy}
        aria-busy={pendingAction === action}
        onClick={() => run(action)}
      >
        {pendingAction === action ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : icon}
        {label}
      </Button>
    );
  };

  return (
    <article
      aria-labelledby={titleId}
      className={cn(
        "rounded-lg border bg-card p-4 text-card-foreground shadow-xs",
        // The source stripe, so a mixed board can be scanned by colour; the tag says it in words.
        source && "border-l-4",
        source?.kind === "drop" && "border-l-brand-purple",
        source?.kind === "menu" && "border-l-brand-blue",
        isNew && "ring-2 ring-primary",
        selected && "border-primary bg-primary/5 ring-2 ring-primary",
        (order.displayState === "CANCELLED" || order.displayState === "EXPIRED") && "opacity-80",
      )}
    >
      <header className="flex items-start justify-between gap-3">
        {selectable && onToggleSelect && (
          <label className="-ml-2 -mt-2 inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-md focus-within:ring-2 focus-within:ring-ring">
            <input
              type="checkbox"
              className="h-5 w-5 cursor-pointer accent-primary"
              checked={selected}
              onChange={() => onToggleSelect(order.id)}
              disabled={locked}
              aria-label={`Select order ${order.billNumber} from ${customerLabel}`}
            />
          </label>
        )}
        <div className="min-w-0 flex-1">
          {source && <SourceTag source={source} />}
          <h3 id={titleId} className="truncate text-base font-semibold">
            {customerLabel}
            {isNew && (
              <span className="ml-2 rounded bg-primary px-1.5 py-0.5 align-middle text-xs font-bold text-primary-foreground">
                New
              </span>
            )}
            {selected && (
              <span className="ml-2 rounded border border-primary px-1.5 py-0.5 align-middle text-xs font-bold">
                Selected
              </span>
            )}
            {order.isSample && (
              <span className="ml-2 rounded border border-border px-1.5 py-0.5 align-middle text-xs font-bold text-muted-foreground">
                Sample
              </span>
            )}
          </h3>
          {/*
            Collapsed: when it came in and what it is, so two orders from one
            buyer can be told apart without opening either.
          */}
          {!expanded && (
            <p className="truncate text-sm text-muted-foreground">
              {placedLabel(created)}
              {firstItem && (
                <>
                  {" · "}
                  {firstItem.qty}× {firstItem.name}
                  {order.items.length > 1 && ` +${order.items.length - 1} more`}
                </>
              )}
            </p>
          )}
          {/* Two short lines on a phone (bill, then time) instead of one that wraps mid-number. */}
          {expanded && (
            <p className="font-mono text-xs text-muted-foreground">
              <span className="block sm:inline">{order.billNumber}</span>
              <span className="hidden sm:inline"> · </span>
              <span className="block sm:inline">
                {formatIstDate(created)} {formatIstTime(created)}
              </span>
            </p>
          )}
        </div>
        <div className="shrink-0 text-right">
          <p className="font-mono text-lg font-bold tabular-nums">{formatINR(order.totalPaise)}</p>
          {/* How it is paid, unless the payment badge already says it ("Pay on delivery", "Paid online"). */}
          {order.displayState !== "PAY_ON_DELIVERY" && !order.paidOnline && (
            <p className="text-xs text-muted-foreground">{order.paymentMethod === "CASH" ? "Cash" : "UPI"}</p>
          )}
        </div>
      </header>

      {/*
        The second line of a collapsed card, and its 44px open / close control:
        status (icon + words), how many items, how it is handed over, and a flag
        when the buyer left a note, so nothing important hides behind the fold.
      */}
      {collapsible && (
        <div className="-mx-2 mt-1 flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={detailsId}
            onClick={() => setOpen((v) => !v)}
            className="flex min-h-11 min-w-0 flex-1 basis-48 items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            {expanded ? (
              <span className="min-w-0 flex-1 text-muted-foreground">Hide details</span>
            ) : (
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <StatusIcon kind={status.kind} storeKind={storeKind} />
                <span className="font-semibold">{status.label}</span>
                {badge && (
                  <span className={badge.kind === "due" || badge.kind === "check" ? "font-semibold" : "text-muted-foreground"}>
                    · <span>{badge.label}</span>
                  </span>
                )}
                <span className="text-muted-foreground">
                  · {itemCount} {itemCount === 1 ? "item" : "items"}
                  {statusSaysHandover ? "" : isPickup ? " · Pickup" : " · Delivery"}
                  {!isPickup && order.deliveryLocality ? ` · ${order.deliveryLocality}` : ""}
                  {slotLabel ? ` · ${slotLabel}` : ""}
                </span>
                {buyerSaysReceived && <span className="font-semibold">· Customer got it</span>}
                {order.feedback && <span className="font-semibold">· Rated {order.feedback.rating} of 5</span>}
                {order.notes && (
                  <span className="inline-flex items-center gap-1 font-semibold text-destructive">
                    <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
                    Has a note
                  </span>
                )}
                <span className="sr-only">. Show details</span>
              </span>
            )}
            {expanded ? (
              <ChevronUp className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
            ) : (
              <ChevronDown className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
            )}
          </button>
          {/*
            Handover day: the next step stays one tap away on a collapsed card. A
            sibling of the toggle, never inside it; same handler (and the same
            "mark paid?" check) as the full button.
          */}
          {!expanded && primaryButton && (
            <Button
              type="button"
              className="mr-2 min-h-11 shrink-0 text-sm font-semibold"
              disabled={busy}
              aria-busy={pendingAction === primaryButton.action}
              onClick={() => run(primaryButton.action)}
            >
              {pendingAction === primaryButton.action ? (
                <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
              ) : (
                primaryButton.icon
              )}
              {primaryButton.label}
            </Button>
          )}
        </div>
      )}

      <div id={detailsId} hidden={!expanded}>
        {expanded && (
          <>
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <p
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold",
                  STATUS_STYLE[status.kind] ?? "border-border bg-muted text-foreground",
                )}
              >
                <StatusIcon kind={status.kind} storeKind={storeKind} />
                <span className="sr-only">Status: </span>
                {status.label}
                {statusSince && <span className="font-normal text-muted-foreground"> · {statusSince}</span>}
              </p>
              {badge && (
                <p
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold",
                    BADGE_STYLE[badge.kind],
                  )}
                >
                  <BadgeIcon kind={badge.kind} />
                  <span className="sr-only">Payment: </span>
                  {badge.label}
                </p>
              )}
            </div>

            {/*
              Not on a To accept card: its status already says "Waiting for you to accept",
              and a row whose next step reads "(•) Accepted" looked like the opposite, on a
              card that is the tallest on the board.
            */}
            {progress && order.bucket !== "new" && <ProgressRow steps={progress} />}

            {awaitingOnline && (
              <p className="mt-3 text-sm text-muted-foreground">
                The customer hasn&rsquo;t paid yet. Nothing to do: once they pay online, this order is confirmed for you.
              </p>
            )}

            {order.displayState === "PAYMENT_SUBMITTED" && (
              <div className="mt-3 rounded-md border border-amber-500/60 bg-amber-50 p-3 text-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
                <p className="text-sm font-bold">Did {formatINR(order.totalPaise)} reach your UPI app?</p>
                {order.upiRef ? (
                  <>
                    <p className="text-xs font-medium">Customer says they paid. Match this UTR in your UPI app:</p>
                    <p className="mt-1 select-all break-all font-mono text-lg font-bold tracking-wider">{order.upiRef}</p>
            </>
          ) : (
            <p className="text-xs font-medium">
              The customer says they paid. Check your UPI app for that amount, then answer below.
            </p>
          )}
          {order.hasPaymentProof && (
            <a
              href={`/api/storefront-orders/${encodeURIComponent(order.id)}/payment-proof`}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 inline-flex min-h-11 items-center gap-2 rounded-md border border-amber-600/50 bg-background px-3 text-sm font-semibold text-foreground hover:bg-amber-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary dark:hover:bg-amber-900/40"
            >
              <ImageIcon className="h-4 w-4 shrink-0" aria-hidden />
              View payment screenshot
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          )}
          {order.hasPaymentProof && (
            <p className="mt-1 text-xs">A screenshot can be edited. Check your UPI app before you tap Yes, received.</p>
          )}
        </div>
      )}

      {order.paymentIssue && (
        <PaymentIssueNotice
          issue={order.paymentIssue}
          gateway={order.onlineGateway}
          billNumber={order.billNumber}
          totalPaise={order.totalPaise}
          canRefund={canRefund}
          canCancel={lateIssue && canCancel}
          busy={busy}
          pendingAction={
            pendingAction === "refund_payment_issue" || pendingAction === "keep_payment_issue" ? pendingAction : null
          }
          onRefund={async () => (await onAction(order.id, "refund_payment_issue")).refundFailed ?? null}
          onKeep={() => void onAction(order.id, "keep_payment_issue")}
          onCancelAndRefund={() => setConfirmCancel(true)}
        />
      )}

      <ul className="mt-3 divide-y text-sm" aria-label="Items">
        {order.items.map((it) => (
          <li key={it.id} className="py-0.5">
            {/* Tap a line to see which product it is: many share a name (lib/order-line-product.ts). */}
            <button
              type="button"
              onClick={() => {
                setViewingItem(it);
                setItemOpen(true);
              }}
              className="flex min-h-11 w-full items-center gap-2 rounded-md py-1 pr-1 text-left hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ItemThumb item={it} />
              <span className="min-w-0 flex-1 break-words">
                <span className="font-mono font-bold tabular-nums">{it.qty} ×</span> {it.name}
                <span className="sr-only">, see photo</span>
              </span>
              <span className="shrink-0 font-mono tabular-nums text-muted-foreground">{formatINR(it.totalPaise)}</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            </button>
          </li>
        ))}
        {(order.discountPaise ?? 0) > 0 && (
          <li className="flex justify-between gap-2 py-1.5 font-semibold">
            <span className="min-w-0 break-words">{discountLabel(order.offerName)}</span>
            <span className="shrink-0 font-mono tabular-nums">−{formatINR(order.discountPaise ?? 0)}</span>
          </li>
        )}
        {order.deliveryFeePaise > 0 && (
          <li className="flex justify-between gap-2 py-1.5 text-muted-foreground">
            <span>Delivery fee</span>
            <span className="font-mono tabular-nums">{formatINR(order.deliveryFeePaise)}</span>
          </li>
        )}
        {balanceDue > 0 && (
          <li className="flex justify-between gap-2 py-1.5 font-semibold">
            <span>
              Advance paid {formatINR(order.advancePaidPaise ?? 0)} · Balance due
            </span>
            <span className="font-mono tabular-nums">{formatINR(balanceDue)}</span>
          </li>
        )}
      </ul>

      {order.notes && (
        <div className="mt-3 flex gap-2 rounded-md border-2 border-destructive/50 bg-destructive/10 p-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden />
          <p>
            <span className="font-bold">Note: </span>
            <span className="whitespace-pre-wrap">{order.notes}</span>
          </p>
        </div>
      )}

      {order.cancelledBy === "buyer" && (cancelReasonLabel || order.cancelNote) && (
        <div className="mt-3 rounded-md border bg-muted/40 p-3 text-sm">
          {cancelReasonLabel && (
            <p>
              <span className="font-bold">Reason: </span>
              {cancelReasonLabel}
            </p>
          )}
          {order.cancelNote && <p className="mt-1 whitespace-pre-wrap">&ldquo;{order.cancelNote}&rdquo;</p>}
        </div>
      )}

      <div className="mt-3 flex items-start gap-2 text-sm">
        {isPickup ? (
          <ShoppingBag className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        ) : (
          <Bike className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        )}
        <p>
          <span className="font-semibold">{isPickup ? "Pickup" : "Delivery"}</span>
          {slotLabel ? (
            <span className="font-semibold"> · {slotLabel}</span>
          ) : isMenuOrder ? (
            <span className="text-muted-foreground"> · No slot selected</span>
          ) : null}
          {!isPickup && order.deliveryLocality && (
            <span className="block font-semibold">{order.deliveryLocality}</span>
          )}
          {!isPickup && order.deliveryAddress && (
            <span className="block whitespace-pre-wrap text-muted-foreground">{order.deliveryAddress}</span>
          )}
        </p>
      </div>

      {buyerSaysReceived && receivedAt && (
        <p className="mt-2 flex items-start gap-2 rounded-md border border-amber-500/60 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:bg-amber-950/40 dark:text-amber-50">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>
            <span className="font-semibold">Customer says they got it</span> · {formatIstTime(receivedAt)}
            {unpaid && <span className="block">Collect the payment, then tap {deliverVerb}.</span>}
          </span>
        </p>
      )}

      {order.feedback && (
        <div className="mt-2 flex gap-2 rounded-md border bg-muted/50 px-3 py-2 text-sm">
          <Star className="mt-0.5 h-4 w-4 shrink-0 fill-primary text-primary" aria-hidden />
          <p className="min-w-0">
            <span className="font-semibold">
              Customer rated this {order.feedback.rating} of 5 · {RATING_WORDS[order.feedback.rating - 1]}
            </span>
            {order.feedback.comment && (
              <span className="block whitespace-pre-wrap break-words">{order.feedback.comment}</span>
            )}
          </p>
        </div>
      )}

      {!isPickup && fs !== "CANCELLED" && fs !== "DELIVERED" && !awaitingOnline && (
        <RiderHandoffButton
          order={order}
          vendorName={vendorName}
          riders={riders}
          // Sending it to a rider is handing it over: the order goes out for delivery.
          onSendToRider={busy ? undefined : (rider) => void onAction(order.id, "dispatch", { riderName: rider.name })}
          className="mt-2"
        />
      )}

      {/* The next step: one big button (with "Not received" beside "Yes, received"). */}
      {cardButtons.length > 0 && <div className="mt-3 flex flex-wrap gap-2 border-t pt-3">{cardButtons.map(btn)}</div>}

      {/* Call and WhatsApp the buyer, and "⋯" for everything else this order can do. */}
      {(order.customerPhone || hasMenu) && (
        <div className="mt-2 flex flex-wrap gap-2">
          {order.customerPhone && (
            <>
              <a
                href={`tel:${order.customerPhone}`}
                className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-md border border-input bg-background px-3 text-sm font-medium hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={`Call ${order.customerName ?? "customer"}`}
              >
                <Phone className="h-4 w-4" aria-hidden />
                Call
              </a>
              <BuyerWhatsAppLinks order={order} phone={order.customerPhone} vendorName={vendorName} />
            </>
          )}
          {hasMenu && (
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="min-h-11 min-w-11 shrink-0"
              disabled={busy}
              aria-label={`More for ${customerLabel}'s order`}
              aria-haspopup="dialog"
              onClick={() => setMoreOpen(true)}
            >
              <MoreHorizontal aria-hidden />
            </Button>
          )}
        </div>
      )}
          </>
        )}
      </div>

      {/* Loaded on the first tap of an item, not with the board. */}
      {viewingItem && (
        <OrderItemSheet item={viewingItem} open={itemOpen} onOpenChange={setItemOpen} storeKind={storeKind} />
      )}

      <ResponsiveDialog open={moreOpen} onOpenChange={setMoreOpen}>
        <ResponsiveDialogContent>
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>{customerLabel}&rsquo;s order</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              {order.billNumber} · {formatINR(order.totalPaise)}
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <ResponsiveDialogBody className="pb-6">
            <ul className="flex flex-col gap-2">
              {menuButtons.map((b) => (
                <li key={b.action}>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-12 w-full justify-start text-sm font-medium"
                    onClick={() => {
                      setMoreOpen(false);
                      run(b.action);
                    }}
                  >
                    {b.icon}
                    {b.label}
                  </Button>
                </li>
              ))}
              {fixes.length > 0 && (
                // Mistake fixes, set apart under their own heading; each asks first.
                <li className="mt-2 border-t pt-3">
                  <p id={`${titleId}-fix`} className="mb-2 text-sm font-semibold">
                    Fix status
                  </p>
                  <ul className="flex flex-col gap-2" aria-labelledby={`${titleId}-fix`}>
                    {fixes.map((a) => (
                      <li key={a}>
                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-12 w-full justify-start text-sm font-medium"
                          onClick={() => {
                            setMoreOpen(false);
                            setFixing(a);
                            setFixOpen(true);
                          }}
                        >
                          <Undo2 aria-hidden />
                          {FIX_COPY[a][0]}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </li>
              )}
              {canCancel && !lateIssue && (
                // Last and set apart: it asks again before it does anything.
                // A late oversold payment is cancelled from its own notice on the card.
                <li className="mt-2 border-t pt-3">
                  <Button
                    type="button"
                    variant="ghost"
                    className="min-h-12 w-full justify-start text-sm font-medium text-destructive hover:bg-destructive/10 hover:text-destructive"
                    onClick={() => {
                      setMoreOpen(false);
                      setRefundFailed(null);
                      setConfirmCancel(true);
                    }}
                  >
                    <Ban aria-hidden />
                    {refundsOnline ? `Cancel and refund ${formatINR(order.totalPaise)}` : "Cancel order"}
                  </Button>
                </li>
              )}
              {cancelNeedsManager && (
                <li className="mt-2 border-t pt-3 text-sm text-muted-foreground">
                  To cancel this paid order: {REFUND_MANAGER_ONLY.charAt(0).toLowerCase()}
                  {REFUND_MANAGER_ONLY.slice(1)}
                </li>
              )}
            </ul>
          </ResponsiveDialogBody>
        </ResponsiveDialogContent>
      </ResponsiveDialog>

      <ConfirmDialog
        open={fixOpen}
        onOpenChange={setFixOpen}
        title={FIX_COPY[fixing][1]}
        description={`${order.billNumber} · ${formatINR(order.totalPaise)}. ${FIX_COPY[fixing][2]}`}
        confirmLabel="Yes, change it"
        cancelLabel="Go back"
        destructive={fixing === "mark_unpaid"}
        onConfirm={() => void onAction(order.id, fixing)}
      />

      <ConfirmDialog
        open={confirmPaid}
        onOpenChange={setConfirmPaid}
        title={order.customerName?.trim() ? `Mark ${customerLabel}\u2019s order paid?` : "Mark this order paid?"}
        description={`${order.billNumber} · ${formatINR(order.totalPaise)}. ${
          order.paymentMethod === "CASH"
            ? "Only do this after you have the cash in hand."
            : "Only do this after you have seen the money in your UPI app."
        }${fs === "PLACED" ? " This also accepts the order." : ""}`}
        confirmLabel="Yes, mark paid"
        cancelLabel="Go back"
        destructive={false}
        onConfirm={() => void onAction(order.id, "mark_paid")}
      />

      <ResponsiveDialog open={confirmCancel} onOpenChange={setConfirmCancel}>
        <ResponsiveDialogContent>
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Cancel {order.customerName?.trim() || "this"}&rsquo;s order?</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              {refundsOnline ? (
                <>
                  {order.billNumber} · {formatINR(order.totalPaise)}. This refunds them through{" "}
                  {onlineGatewayName(order.onlineGateway)}. {refundTerms(order.onlineGateway)} Let them know on WhatsApp.
                </>
              ) : (
                <>
                  {order.billNumber} · {formatINR(order.totalPaise)}. If they paid, refund them from your UPI app. Let
                  them know on WhatsApp.
                </>
              )}
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          {refundsOnline && refundFailed && (
            <ResponsiveDialogBody>
              <Notice tone="danger" role="alert">
                <p className="font-medium">{refundFailedMessage(refundFailed, order.onlineGateway)}</p>
                <p className="mt-1">
                  If you cancel anyway, the customer gets nothing back until you refund them from your{" "}
                  {onlineGatewayName(order.onlineGateway)} dashboard.
                </p>
              </Notice>
            </ResponsiveDialogBody>
          )}
          {order.paymentStatus === "PAID" && !refundsOnline && (
            <ResponsiveDialogBody>
              <p className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm font-medium">
                This order is marked paid. Cancelling removes {formatINR(order.totalPaise)} from your sales; you
                must refund the buyer yourself.
              </p>
            </ResponsiveDialogBody>
          )}
          <ResponsiveDialogFooter>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setConfirmCancel(false)}>
              Keep order
            </Button>
            {refundsOnline ? (
              <>
                {refundFailed && (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={busy}
                    onClick={() => {
                      setConfirmCancel(false);
                      void onAction(order.id, "cancel", { refund: "manual" });
                    }}
                  >
                    Cancel anyway, I&rsquo;ll refund from {onlineGatewayName(order.onlineGateway)}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="destructive"
                  className="min-h-11"
                  disabled={busy}
                  aria-busy={pendingAction === "cancel"}
                  onClick={async () => {
                    setRefundFailed(null);
                    const result = await onAction(order.id, "cancel", { refund: "razorpay" });
                    if (result.refundFailed) setRefundFailed(result.refundFailed);
                    else setConfirmCancel(false);
                  }}
                >
                  {pendingAction === "cancel" && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />}
                  Cancel and refund {formatINR(order.totalPaise)}
                </Button>
              </>
            ) : (
              <Button
                type="button"
                variant="destructive"
                className="min-h-11"
                onClick={() => {
                  setConfirmCancel(false);
                  void onAction(order.id, "cancel");
                }}
              >
                Yes, cancel order
              </Button>
            )}
          </ResponsiveDialogFooter>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </article>
  );
}
