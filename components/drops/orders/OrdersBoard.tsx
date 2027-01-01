"use client";

import type { FulfilmentMode, StaffRole } from "@prisma/client";
import {
  BellRing,
  CalendarDays,
  ChefHat,
  ChevronDown,
  CircleAlert,
  Loader2,
  Mic,
  PackageCheck,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Share2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { toast } from "sonner";

import type { OverflowLink } from "@/components/drops/orders/BoardMenus";
import { BulkActionBar } from "@/components/drops/orders/BulkActionBar";
import { OrderCard, type OrderActionOpts, type OrderActionResult, type OrderSource } from "@/components/drops/orders/OrderCard";
import { PushAlertsBarButton } from "@/components/push/PushAlertsBarButton";
import { Button } from "@/components/ui/button";
import { RadioOption } from "@/components/ui/radio-option";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { usePushAlerts } from "@/hooks/usePushAlerts";
import { onlineGatewayName } from "@/lib/online-gateway";
import type { DeliveryRider } from "@/lib/delivery-riders";
import { formatINR } from "@/lib/currency";
import { dropStateLabel } from "@/lib/drop-state";
import type { EffectiveDropStatus } from "@/lib/drops";
import {
  BOARD_FILTER_IDS,
  boardFilterLabel,
  boardPollKind,
  boardSections,
  countByFilter,
  dropOrdersHref,
  filterByHandover,
  filterOrders,
  firstName,
  groupByFulfilment,
  groupIdsByDrop,
  isDropFrozen,
  liveEffectiveStatus,
  newOrderIds,
  newOrdersTab,
  orderActionBase,
  ordersInScope,
  prepFromOrders,
  searchOrders,
  summarizeOrders,
  type BoardFilter,
  type BoardOrder,
  type BoardScope,
  type HandoverFilter,
  type OrderAction,
  type PrepRow,
} from "@/lib/drops-board";
import type { BoardDrop } from "@/lib/drops-board-server";
import { shareOrOpenWhatsApp } from "@/lib/drops-share";
import { formatIstTime, formatRelativeIstDay, formatWindowWithDay } from "@/lib/drops-time";
import { BOARD_POLL_MS, toMakeFromOrders } from "@/lib/menu-orders-board";
import {
  BULK_ORDER_MAX,
  bulkActionCounts,
  bulkResultMessage,
  bulkTargets,
  isBulkSelectable,
  pruneSelection,
  type BulkOrderAction,
  type BulkOrderResult,
} from "@/lib/order-bulk";
import {
  PUSH_ARRIVED_EVENT,
  readOrderSoundPref,
  speakNewOrder,
  writeOrderSoundPref,
  type PushArrivedDetail,
} from "@/lib/order-voice";
import { REFUND_MANAGER_ONLY } from "@/lib/payment-issue";
import { countItems, type StoreKind, type StoreVocabulary } from "@/lib/store-vocabulary";
import { cn } from "@/lib/utils";

// The select primitives are heavy and only a vendor with two or more sources
// gets a picker, so it loads after the board. The placeholder holds its place.
const BoardScopePicker = dynamic(() => import("@/components/drops/orders/BoardScopePicker"), {
  ssr: false,
  loading: () => <div aria-hidden className="h-11 w-40 rounded-md border border-input" />,
});
// The header's menus load after the board; each placeholder holds its control's place.
const BoardShareMenu = dynamic(() => import("@/components/drops/orders/BoardMenus").then((m) => m.BoardShareMenu), {
  loading: () => <div aria-hidden className="h-11 w-28 rounded-md bg-primary/40" />,
});
const BoardOverflowMenu = dynamic(() => import("@/components/drops/orders/BoardMenus").then((m) => m.BoardOverflowMenu), {
  loading: () => <div aria-hidden className="h-11 w-11 rounded-md border border-input" />,
});
const MenuStatusPill = dynamic(() => import("@/components/drops/orders/BoardMenus").then((m) => m.MenuStatusPill), {
  loading: () => <div aria-hidden className="h-11 w-36 rounded-full border border-input" />,
});
const BoardInfoHint = dynamic(() => import("@/components/drops/orders/BoardMenus").then((m) => m.BoardInfoHint), {
  loading: () => <div aria-hidden className="h-11 w-11" />,
});
// Only an open pre-order with no orders yet shows it (with the Instagram story
// button and its AI form), so it loads when that empty state appears.
const ShareDropButton = dynamic(() => import("@/components/drops/ShareDropButton").then((m) => m.ShareDropButton), {
  loading: () => <div aria-hidden className="h-11 w-full rounded-full bg-primary/40" />,
});

// Opened from To make, so it loads on that tap.
const HandsFreeDialog = dynamic(() => import("@/components/drops/orders/HandsFreeDialog").then((m) => m.HandsFreeDialog), {
  ssr: false,
});

const MAX_TIMEOUT_MS = 2_147_483_647;
/** Coming back to the tab (e.g. tapping a push alert) refetches at most this often. */
const VISIBLE_REFETCH_MIN_MS = 30_000;

type Props = {
  vendorName: string;
  vendorSlug: string;
  /** "Order from menu" is switched on (Settings → Online orders). */
  acceptMenuOrders: boolean;
  menuFulfilmentMode: FulfilmentMode;
  initialOrders: BoardOrder[];
  initialDrops: BoardDrop[];
  /** From `?drop=`: open the board narrowed to this drop (ignored if it is not on the board). */
  initialDropId: string | null;
  initialSignal: number | null;
  /** The viewer's role here. Drops are MANAGER+, so a cashier is never sent to build one. */
  staffRole: StaffRole;
  /** Saved delivery riders (Settings → Online orders): "Send to <name>" on delivery orders. */
  riders?: DeliveryRider[];
  /** The store's words for its catalogue (lib/store-vocabulary.ts). */
  vocab: StoreVocabulary;
  /** The store's voice language, for hands-free mode. */
  voiceLang: string;
};

type OrdersResponse = { data: BoardOrder[]; drops: BoardDrop[]; signal: number | null };
type BulkResponse = { data?: BulkOrderResult & { orders: BoardOrder[] }; error?: string };

const EMPTY_SELECTION: ReadonlySet<string> = new Set();
const NO_IDS: readonly string[] = [];

/** A handful of orders is read at a glance; the search box appears from here. */
const SEARCH_MIN_ORDERS = 6;

const HANDOVER_FILTERS: { id: HandoverFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "pickup", label: "Pickup" },
  { id: "delivery", label: "Delivery" },
];

const ORDERS_URL = "/api/storefront-orders";
const SIGNAL_URL = "/api/storefront-orders/signal";

const MENU_MODE_LABEL: Record<FulfilmentMode, string> = {
  PICKUP: "Pickup only",
  DELIVERY: "Delivery only",
  BOTH: "Delivery or pickup",
};

function allBoardScope(vocab: StoreVocabulary): string {
  return `Every online order, from your ${vocab.catalogue} and from your pre-orders: the last 3 days, plus older ones still open.`;
}

function catalogueBoardScope(vocab: StoreVocabulary): string {
  return `Orders customers placed from your ${vocab.catalogue} in the last 3 days, plus older ones still open.`;
}

/** The toast after an action. It names the tab the order moved to, as the tab row does. */
function actionDone(action: OrderAction, kind: StoreKind): string {
  const toMake = boardFilterLabel("preparing", kind);
  const toHandOver = boardFilterLabel("ready", kind);
  switch (action) {
    case "confirm":
      return `Order accepted. It's in ${toMake}.`;
    case "mark_paid":
      return "Marked paid";
    case "reject_payment":
      return "Marked not received";
    case "cancel":
      return "Order cancelled";
    case "mark_ready":
      return `Marked ready. It's in ${toHandOver}.`;
    case "unready":
      return `Back in ${toMake}`;
    case "dispatch":
      return `Out for delivery. It's in ${toHandOver}.`;
    case "deliver":
      return "Marked delivered";
    case "undeliver":
      return "Moved back: not handed over yet";
    case "mark_unpaid":
      return "Marked not paid";
    case "uncancel":
      return "Order reopened";
    case "refund_payment_issue":
      return "Refund sent";
    case "keep_payment_issue":
      return "Done";
    case "keep_order":
      return "Order kept";
    case "refund_now":
      return "Refunded";
  }
}

/** What an empty tab says when the store has orders, just none at this stage. */
function emptyStage(filter: Exclude<BoardFilter, "new">, kind: StoreKind): string {
  switch (filter) {
    case "preparing":
      return kind === "goods"
        ? "Nothing to pack right now. Accepted orders wait here."
        : "Nothing to make right now. Accepted orders wait here.";
    case "ready":
      return "Nothing waiting to be picked up or delivered.";
    case "done":
      return "No finished orders in the last 3 days.";
  }
}

const SEGMENT_BTN =
  "inline-flex min-h-11 items-center justify-center gap-1 rounded-md border px-2 text-sm font-medium focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring";

const STATUS_BADGE = "inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold";

function beep(ctx: AudioContext | null) {
  if (!ctx) return;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch {
    // Audio is a nicety; the aria-live announcement and "New" badge still fire.
  }
}

export function OrdersBoard({
  vendorName,
  vendorSlug,
  acceptMenuOrders: initialAcceptMenuOrders,
  menuFulfilmentMode,
  initialOrders,
  initialDrops,
  initialDropId,
  initialSignal,
  staffRole,
  riders = [],
  vocab,
  voiceLang,
}: Props) {
  const [orders, setOrders] = useState(initialOrders);
  const [acceptMenuOrders, setAcceptMenuOrders] = useState(initialAcceptMenuOrders);
  const [menuStatusPending, setMenuStatusPending] = useState(false);
  // Paused from this page: the menu stays a source even with no orders on it,
  // so the status pill that can turn it back on doesn't vanish under her thumb.
  const [pausedHere, setPausedHere] = useState(false);
  const [drops, setDrops] = useState(initialDrops);
  const [scope, setScope] = useState<BoardScope>(initialDropId ?? "all");
  const [filter, setFilter] = useState<BoardFilter>("new");
  const [refreshing, setRefreshing] = useState(false);
  const [pending, setPending] = useState<{ orderId: string; action: OrderAction } | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(EMPTY_SELECTION);
  const [bulkPending, setBulkPending] = useState<BulkOrderAction | null>(null);
  const [newIds, setNewIds] = useState<Set<string>>(() => new Set());
  const [announcement, setAnnouncement] = useState("");
  // Orders that arrived and have not been looked at yet: the "N new orders —
  // show" button. Cleared when she taps it or acts on any order.
  const [unseenIds, setUnseenIds] = useState<readonly string[]>(NO_IDS);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [handover, setHandover] = useState<HandoverFilter>("all");
  /** null = never opened, so its code isn't loaded. */
  const [handsFree, setHandsFree] = useState<boolean | null>(null);
  const [soundOn, setSoundOn] = useState(false);
  /** Saved choice was "on" but audio is still locked until the first tap. */
  const [soundPending, setSoundPending] = useState(false);
  /** Last successful check for new orders (orders fetch or signal check). Set after mount. */
  const [lastChecked, setLastChecked] = useState<Date | null>(null);
  const [now, setNow] = useState(() => new Date());
  /** null = KV unavailable → fallback mode. */
  const [signalMode, setSignalMode] = useState<"kv" | "fallback">(initialSignal === null ? "fallback" : "kv");

  const signalRef = useRef<number | null>(initialSignal);
  const ordersRef = useRef(orders);
  ordersRef.current = orders;
  const audioRef = useRef<AudioContext | null>(null);
  const soundRef = useRef(soundOn);
  soundRef.current = soundOn;
  const inFlight = useRef(false);
  const lastVisibleRefetch = useRef(0);
  // The drop the vendor last opened stays on the board across refetches, even
  // once it is old enough to have dropped off by itself (see loadOrdersBoard).
  const pinnedDropRef = useRef<string | null>(initialDropId);
  const rootRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Partial<Record<BoardFilter, HTMLButtonElement | null>>>({});
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchToggleRef = useRef<HTMLButtonElement>(null);
  // The shared phone-alerts store (hooks/usePushAlerts.ts): the bar's control
  // already subscribes to it, so reading it here asks the browser nothing new.
  const push = usePushAlerts();

  // What the board can be narrowed to. With a single source there is nothing to
  // choose, so the board simply is that source (and shows its details).
  const showMenu = acceptMenuOrders || pausedHere || orders.some((o) => o.dropId === null);
  const sources = useMemo<BoardScope[]>(
    () => [...(showMenu ? ["menu"] : []), ...drops.map((d) => d.id)],
    [showMenu, drops],
  );
  const activeScope: BoardScope =
    sources.length === 1 ? sources[0]! : scope !== "all" && sources.includes(scope) ? scope : "all";
  const drop = drops.find((d) => d.id === activeScope) ?? null;
  const effective: EffectiveDropStatus | null = drop ? liveEffectiveStatus(drop, now) : null;

  const frozenDropIds = useMemo(
    () => new Set(drops.filter((d) => isDropFrozen(d.status)).map((d) => d.id)),
    [drops],
  );
  const isFrozen = useCallback(
    (o: { dropId: string | null }) => o.dropId !== null && frozenDropIds.has(o.dropId),
    [frozenDropIds],
  );

  const refresh = useCallback(async (opts?: { manual?: boolean; quiet?: boolean }) => {
    if (inFlight.current) return;
    inFlight.current = true;
    if (opts?.manual) setRefreshing(true);
    try {
      const pin = pinnedDropRef.current;
      const res = await fetch(pin ? `${ORDERS_URL}?drop=${encodeURIComponent(pin)}` : ORDERS_URL, {
        cache: "no-store",
      });
      if (!res.ok) {
        if (opts?.manual) toast.error("Could not refresh orders");
        return;
      }
      const body = (await res.json()) as OrdersResponse;
      const fresh = newOrderIds(ordersRef.current, body.data);
      if (fresh.length > 0) {
        const newest = body.data.find((o) => o.id === fresh[0]);
        setAnnouncement(
          fresh.length === 1
            ? `New order from ${firstName(newest?.customerName)}`
            : `${fresh.length} new orders, latest from ${firstName(newest?.customerName)}`,
        );
        setNewIds((prev) => new Set([...Array.from(prev), ...fresh]));
        setUnseenIds((prev) => [...prev, ...fresh]);
        // Chime, then the spoken alert — unless the push already said it.
        if (soundRef.current && !opts?.quiet) {
          beep(audioRef.current);
          speakNewOrder(fresh.length === 1 ? newest?.customerName : null);
        }
      }
      signalRef.current = body.signal;
      setSignalMode(body.signal === null ? "fallback" : "kv");
      setOrders(body.data);
      setDrops(body.drops);
      setNow(new Date());
      setLastChecked(new Date());
    } catch {
      if (opts?.manual) toast.error("Could not refresh orders. Check your internet.");
    } finally {
      inFlight.current = false;
      if (opts?.manual) setRefreshing(false);
    }
  }, []);

  // Re-render exactly when a drop opens / closes, so polling starts / stops on
  // time without a network call. Pure client timer — touches nothing remote.
  const nextEdgeAt = useMemo(() => {
    const t = now.getTime();
    const edges = drops
      .flatMap((d) => [d.opensAt, d.closesAt])
      .filter((x): x is string => Boolean(x))
      .map((x) => new Date(x).getTime())
      .filter((ms) => ms > t);
    return edges.length > 0 ? Math.min(...edges) : null;
  }, [drops, now]);
  useEffect(() => {
    if (nextEdgeAt === null) return;
    const id = window.setTimeout(
      () => setNow(new Date()),
      Math.min(Math.max(nextEdgeAt - Date.now(), 0) + 500, MAX_TIMEOUT_MS),
    );
    return () => window.clearTimeout(id);
  }, [nextEdgeAt]);

  // New-order detection without pinning Neon awake. Instant alerts come from Web
  // Push (lib/push.ts); polling is only a fallback, so the board ticks every
  // 6 min — above Neon's 5-min idle timeout, since each tick's session check
  // reads Postgres.
  //  - KV available: read the Upstash counter, refetch only when it moves.
  //  - No KV: refetch directly, only while something is taking orders.
  //  - Only while the tab is visible; returning to the tab refetches once.
  //  - Nothing at all unless a buyer could order right now: "order from menu"
  //    is on, or a drop is open (or about to open). See `boardPollKind`.
  const pollKind = boardPollKind({
    acceptMenuOrders,
    dropStatuses: drops.map((d) => liveEffectiveStatus(d, now)),
    signalMode,
  });

  useEffect(() => {
    if (!pollKind) return;
    let cancelled = false;

    const tick = async () => {
      if (cancelled || document.visibilityState !== "visible") return;
      if (pollKind === "fallback") {
        await refresh();
        return;
      }
      try {
        const res = await fetch(SIGNAL_URL, { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const { signal } = (await res.json()) as { signal: number | null };
        if (signal === null) {
          setSignalMode("fallback");
          return;
        }
        if (signal !== signalRef.current) await refresh();
        else setLastChecked(new Date());
      } catch {
        // Offline for a moment; next tick retries.
      }
    };

    const id = window.setInterval(tick, BOARD_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [pollKind, refresh]);

  // The server-rendered orders were just fetched; start the clock on mount
  // (not during render) so server and client markup match.
  useEffect(() => {
    setLastChecked(new Date());
    lastVisibleRefetch.current = Date.now();
  }, []);

  // Returning to the tab (unlocking the phone, tapping a push alert) refetches
  // once, at most every 30 s. Event-driven, not polling: nothing runs while the
  // tab stays hidden, so it never keeps Neon awake.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      const t = Date.now();
      if (t - lastVisibleRefetch.current < VISIBLE_REFETCH_MIN_MS) return;
      lastVisibleRefetch.current = t;
      void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh]);

  // A push for this vendor reached the device (components/push/OrderVoiceAlerts.tsx):
  // show the order now instead of at the next poll. One read, only when
  // something actually happened.
  useEffect(() => {
    const onPush = (e: Event) => {
      const detail = (e as CustomEvent<PushArrivedDetail>).detail;
      if (!detail || detail.kind === "test") return;
      void refresh({ quiet: detail.announced });
    };
    window.addEventListener(PUSH_ARRIVED_EVENT, onPush);
    return () => window.removeEventListener(PUSH_ARRIVED_EVENT, onPush);
  }, [refresh]);

  // Created inside a tap, so mobile browsers allow it to play later.
  const unlockAudio = useCallback((withBeep: boolean) => {
    try {
      if (!audioRef.current) {
        const Ctor =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        audioRef.current = Ctor ? new Ctor() : null;
      }
      void audioRef.current?.resume();
      if (withBeep) beep(audioRef.current);
    } catch {
      audioRef.current = null;
    }
  }, []);

  // Restore the per-device Sound choice. Browsers block audio until a tap, so a
  // saved "on" waits for the first tap anywhere on the page.
  useEffect(() => {
    if (readOrderSoundPref()) setSoundPending(true);
  }, []);

  useEffect(() => {
    if (!soundPending) return;
    const onTap = (e: Event) => {
      // The Sound button handles its own tap.
      if (e.target instanceof Element && e.target.closest("[data-sound-toggle]")) return;
      unlockAudio(false);
      // After the tap has been handled: a re-render in the middle of the click
      // makes React drop the change of a checkbox that was the thing tapped.
      setTimeout(() => {
        setSoundOn(true);
        setSoundPending(false);
      }, 0);
    };
    document.addEventListener("click", onTap, true);
    return () => document.removeEventListener("click", onTap, true);
  }, [soundPending, unlockAudio]);

  const toggleSound = () => {
    const turnOn = soundPending || !soundOn;
    if (turnOn) {
      unlockAudio(true);
      // Inside the tap: lets the vendor hear the alert, and unlocks speech on iOS.
      speakNewOrder();
    }
    setSoundPending(false);
    setSoundOn(turnOn);
    writeOrderSoundPref(turnOn);
  };

  const seenNewOrders = () => {
    setUnseenIds(NO_IDS);
    setAnnouncement("");
  };

  const runAction = async (orderId: string, action: OrderAction, opts?: OrderActionOpts): Promise<OrderActionResult> => {
    const order = ordersRef.current.find((o) => o.id === orderId);
    if (!order) return { ok: false };
    setPending({ orderId, action });
    try {
      const res = await fetch(`${orderActionBase(order.dropId)}/${encodeURIComponent(orderId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...(opts?.riderName ? { riderName: opts.riderName } : {}),
          ...(opts?.refund ? { refund: opts.refund } : {}),
          ...(action === "cancel" && opts?.cancelReason ? { cancelReason: opts.cancelReason } : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { data?: BoardOrder; error?: string; reason?: string };
      if (res.ok && body.data) {
        const updated = body.data;
        setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
        setNewIds((prev) => {
          const next = new Set(prev);
          next.delete(updated.id);
          return next;
        });
        seenNewOrders();
        if (action === "deliver") {
          // A slip of the thumb at the door: one tap puts it back (the card's own
          // "Undo delivered" is a filter away by now).
          toast.success(updated.fulfilmentType === "PICKUP" ? "Marked picked up" : actionDone("deliver", vocab.kind), {
            duration: 8000,
            classNames: { actionButton: "min-h-11" },
            action: { label: "Undo", onClick: () => void runAction(updated.id, "undeliver") },
          });
        } else if (action === "dispatch" && opts?.riderName) {
          toast.success(`Out for delivery with ${opts.riderName}`);
        } else if (action === "cancel" && order.refundableOnline && opts?.refund !== "manual") {
          toast.success("Order cancelled, refund sent");
        } else if (action === "cancel" && order.refundableOnline) {
          // "Cancel anyway": nothing went back, so say who sends it.
          toast.success(`Order cancelled. Refund ${formatINR(order.totalPaise)} from your ${onlineGatewayName(order.onlineGateway)} dashboard.`, {
            duration: 8000,
          });
        } else {
          toast.success(actionDone(action, vocab.kind));
        }
        return { ok: true };
      }
      // The card says why, next to what the seller can do about it.
      if (body.error === "refund_failed") return { ok: false, refundFailed: body.reason ?? "refused" };
      if (body.error === "manager_required") {
        toast.error(REFUND_MANAGER_ONLY);
      } else if (body.error === "drop_frozen") {
        toast.error("Orders are locked. Only payment and delivery can change now.");
      } else if (body.error === "sold_out" || body.error === "out_of_stock") {
        toast.error("Can't reopen: not enough left in stock.");
      } else if (body.error === "paid_online") {
        toast.error("Paid online, so this can't be changed.");
      } else if (body.error === "buyer_cancelled") {
        toast.error("The customer cancelled this order, so it can't be reopened.");
      } else if (body.error === "invalid_state") {
        toast.error("This order changed on another device. Refreshed.");
      } else if (res.status === 404) {
        toast.error("Order not found.");
      } else {
        toast.error("Could not update the order. Try again.");
      }
      await refresh();
      return { ok: false };
    } catch {
      toast.error("No internet. The order was not changed.");
      return { ok: false };
    } finally {
      setPending(null);
    }
  };

  const scoped = useMemo(() => ordersInScope(orders, activeScope), [orders, activeScope]);
  const summary = useMemo(() => summarizeOrders(scoped), [scoped]);
  const dropItems = drop?.items;
  const prep = useMemo(() => (dropItems ? prepFromOrders(dropItems, scoped) : []), [dropItems, scoped]);
  // "To make" is about today's menu orders. A drop is cooked on its own day and
  // has its own "To cook" line and prep sheet, so its dishes are never mixed in.
  const showToMake = !drop && showMenu;
  const toMake = useMemo(
    () => (showToMake ? toMakeFromOrders(ordersInScope(scoped, "menu")) : []),
    [showToMake, scoped],
  );
  const counts = useMemo(() => countByFilter(scoped), [scoped]);
  const inFilter = useMemo(() => filterOrders(scoped, filter), [scoped, filter]);
  // Handover day: Preparing and Ready split into what is collected and what goes out.
  const showHandover = useMemo(() => {
    if (filter !== "preparing" && filter !== "ready") return false;
    const { pickup, delivery } = groupByFulfilment(inFilter);
    return pickup.length > 0 && delivery.length > 0;
  }, [filter, inFilter]);
  const activeHandover: HandoverFilter = showHandover ? handover : "all";
  const trimmedQuery = query.trim();
  // Search is over the list already on the device (no request, no timer), and
  // over every tab: a buyer asking "where's my order?" may be at any stage.
  const visible = useMemo(
    () => (trimmedQuery ? searchOrders(scoped, trimmedQuery) : filterByHandover(inFilter, activeHandover)),
    [scoped, inFilter, activeHandover, trimmedQuery],
  );
  // The tab's groups (To hand over: waiting for pickup, ready to send, on the way).
  const sections = useMemo(
    () =>
      trimmedQuery
        ? [{ id: "results", heading: "", showHeading: false, orders: visible }]
        : boardSections(visible, vocab.kind),
    [trimmedQuery, visible, vocab.kind],
  );
  const showSearch = scoped.length >= SEARCH_MIN_ORDERS || query !== "";
  const searchExpanded = searchOpen || query !== "";

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  const closeSearch = () => {
    setQuery("");
    setSearchOpen(false);
    setSelected(EMPTY_SELECTION);
    searchToggleRef.current?.focus();
  };
  const unseenCount = useMemo(() => {
    if (unseenIds.length === 0) return 0;
    const ids = new Set(unseenIds);
    return orders.filter((o) => ids.has(o.id)).length;
  }, [orders, unseenIds]);
  const toCook = prep.filter((p) => p.qtyOrdered > 0);

  // Selection is limited to what is on screen and still actionable: derived, so
  // a refetch that moves an order to another tab silently drops it.
  const activeSelected = useMemo(() => pruneSelection(selected, visible, isFrozen), [selected, visible, isFrozen]);
  const selectableVisible = useMemo(() => visible.filter((o) => isBulkSelectable(o, isFrozen(o))), [visible, isFrozen]);
  const bulkCounts = useMemo(() => bulkActionCounts(visible, activeSelected, isFrozen), [visible, activeSelected, isFrozen]);
  const allSelected = selectableVisible.length > 0 && selectableVisible.every((o) => activeSelected.has(o.id));
  const someSelected = activeSelected.size > 0 && !allSelected;

  const selectAllRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected;
  }, [someSelected]);

  const toggleSelect = useCallback((orderId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  }, []);

  const toggleSelectAll = () => {
    setSelected(allSelected ? EMPTY_SELECTION : new Set(selectableVisible.map((o) => o.id)));
  };

  const changeFilter = (f: BoardFilter) => {
    setFilter(f);
    setSelected(EMPTY_SELECTION);
  };

  // Arrow keys move between the filter tabs (one tab stop for the whole row).
  const onTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = BOARD_FILTER_IDS.indexOf(filter);
    const last = BOARD_FILTER_IDS.length - 1;
    const next =
      e.key === "ArrowRight"
        ? i === last
          ? 0
          : i + 1
        : e.key === "ArrowLeft"
          ? i === 0
            ? last
            : i - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : -1;
    if (next < 0) return;
    e.preventDefault();
    const id = BOARD_FILTER_IDS[next]!;
    changeFilter(id);
    tabRefs.current[id]?.focus();
  };

  const changeScope = (next: BoardScope) => {
    const isDrop = next !== "all" && next !== "menu";
    if (isDrop) pinnedDropRef.current = next;
    setScope(next);
    setSelected(EMPTY_SELECTION);
    // Keep the address in step, so a reload or coming back from the prep sheet
    // lands on the same drop.
    window.history.replaceState(null, "", isDrop ? dropOrdersHref(next) : "/orders");
  };

  // "N new orders — show": whatever tab, search or drop she was looking at, land
  // on the new orders at the top of their tab.
  const showNewOrders = () => {
    const inScope = new Set(scoped.map((o) => o.id));
    if (unseenIds.some((id) => !inScope.has(id))) changeScope("all");
    const unseen = new Set(unseenIds);
    const tab = newOrdersTab(orders.filter((o) => unseen.has(o.id)));
    changeFilter(tab);
    setQuery("");
    setSearchOpen(false);
    seenNewOrders();
    rootRef.current?.scrollIntoView({ block: "start" });
    // The button she tapped is gone; keep focus on the list's own tab.
    tabRefs.current[tab]?.focus({ preventScroll: true });
  };

  const shareStore = () => {
    const url = `${window.location.origin}/s/${encodeURIComponent(vendorSlug)}`;
    void shareOrOpenWhatsApp({ title: vendorName, text: `Order from ${vendorName}: ${url}`, url });
  };

  const changeAcceptMenuOrders = async (next: boolean) => {
    if (next === acceptMenuOrders || menuStatusPending) return;
    setMenuStatusPending(true);
    try {
      const res = await fetch("/api/vendor", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acceptMenuOrders: next }),
      });
      if (res.ok) {
        setAcceptMenuOrders(next);
        if (!next) setPausedHere(true);
        toast.success(
          next
            ? `Customers can now order from your ${vocab.catalogue}.`
            : `Paused. Customers can't order from your ${vocab.catalogue} until you turn it back on.`,
        );
        return;
      }
      const { error } = (await res.json().catch(() => ({}))) as { error?: string };
      toast.error(
        error === "storefront_not_published"
          ? "Publish your store first, so customers have a page to order from."
          : error === "no_payment_method"
            ? "Customers need a way to pay. Add your UPI ID, or allow pay on delivery."
            : res.status === 403
              ? "Only the owner can change this setting."
              : "Could not save. Try again.",
      );
    } catch {
      toast.error("No internet. Nothing was changed.");
    } finally {
      setMenuStatusPending(false);
    }
  };

  const targetsFor = (action: BulkOrderAction) => bulkTargets(visible, activeSelected, action, isFrozen);

  const runBulk = async (action: BulkOrderAction) => {
    const targets = targetsFor(action);
    if (targets.length === 0) return;
    setBulkPending(action);
    const result: BulkOrderResult = { succeeded: [], failed: [] };
    const changed: BoardOrder[] = [];
    let requestFailed = false;
    try {
      // A selection can span menu orders and several drops; each goes to its own
      // route. A route takes at most 50 ids, so a big batch goes in a few calls,
      // one after another.
      send: for (const group of groupIdsByDrop(targets)) {
        for (let i = 0; i < group.ids.length; i += BULK_ORDER_MAX) {
          const res = await fetch(`${orderActionBase(group.dropId)}/bulk`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ orderIds: group.ids.slice(i, i + BULK_ORDER_MAX), action }),
          });
          const body = (await res.json().catch(() => ({}))) as BulkResponse;
          if (!res.ok || !body.data) {
            requestFailed = true;
            break send;
          }
          result.succeeded.push(...body.data.succeeded);
          result.failed.push(...body.data.failed);
          changed.push(...body.data.orders);
        }
      }
    } catch {
      requestFailed = true;
    }

    if (changed.length > 0) {
      const byId = new Map(changed.map((o) => [o.id, o]));
      setOrders((prev) => prev.map((o) => byId.get(o.id) ?? o));
      setNewIds((prev) => {
        const next = new Set(prev);
        changed.forEach((o) => next.delete(o.id));
        return next;
      });
      seenNewOrders();
    }
    setSelected(EMPTY_SELECTION);
    setBulkPending(null);

    if (requestFailed) {
      toast.error(
        result.succeeded.length > 0
          ? `${result.succeeded.length} changed, then the connection dropped. Refreshed.`
          : "Could not update the orders. Check your internet and try again.",
      );
      await refresh();
      return;
    }
    const msg = bulkResultMessage(action, result);
    if (msg.kind === "success") toast.success(msg.text);
    else toast.error(msg.text);
    if (result.failed.length > 0) await refresh();
  };

  const pollNote = !pollKind
    ? "Not checking for new orders automatically. Tap Refresh to update."
    : push.view === "subscribed"
      ? "New orders appear automatically while this screen is open."
      : push.view === "default" || push.view === "denied" || push.view === "ios-needs-install"
        ? "Checks every few minutes. Turn on phone alerts to see orders instantly."
        : "Checks every few minutes. Tap Refresh to check now.";

  // Pending: the seller left sound on, but the browser plays nothing until one tap on this page.
  const soundLabel = soundOn
    ? "Order sounds on"
    : soundPending
      ? "Order sounds on — tap once to allow"
      : "Order sounds off — tap to turn on";

  const dropTitles = useMemo(() => new Map(drops.map((d) => [d.id, d.title])), [drops]);
  // Only worth saying where an order came from while the list mixes sources.
  const sourceOf = (o: BoardOrder): OrderSource | undefined =>
    activeScope !== "all"
      ? undefined
      : o.dropId === null
        ? { kind: "menu", label: vocab.catalogueOrder }
        : { kind: "drop", label: dropTitles.get(o.dropId) ?? "" };

  const storeIsLive = acceptMenuOrders || drops.some((d) => liveEffectiveStatus(d, now) === "OPEN");

  const canEditDrops = staffRole !== "CASHIER";
  const newDropAction = canEditDrops ? (
    <Button asChild>
      <Link href="/drops/new">
        <Plus aria-hidden />
        New pre-order
      </Link>
    </Button>
  ) : undefined;
  // Every empty list says what would fill it and offers the one next step.
  let empty: { title?: string; description: string; action?: ReactNode; live?: boolean };
  if (trimmedQuery && scoped.length > 0) {
    empty = {
      title: `No orders match “${trimmedQuery}”`,
      description: "Try a name, a bill number or the last 4 digits of a phone number.",
      action: (
        <Button type="button" variant="outline" onClick={() => setQuery("")}>
          <X aria-hidden />
          Clear search
        </Button>
      ),
      live: true,
    };
  } else if (scoped.length > 0) {
    empty =
      filter === "new"
        ? {
            title: "All caught up",
            description: "No new order needs you right now.",
            action:
              counts.preparing > 0 ? (
                <Button type="button" variant="outline" onClick={() => changeFilter("preparing")}>
                  Orders {boardFilterLabel("preparing", vocab.kind).toLowerCase()} ({counts.preparing})
                </Button>
              ) : undefined,
          }
        : { description: emptyStage(filter, vocab.kind) };
  } else if (drop) {
    empty =
      effective === "OPEN"
        ? {
            title: "No orders yet",
            description: "Share your pre-order on WhatsApp to get the first one.",
            action: (
              <div className="w-full max-w-sm">
                <ShareDropButton
                  compact
                  dropId={drop.id}
                  vendorName={vendorName}
                  vendorSlug={vendorSlug}
                  dropTitle={drop.title}
                  closesAt={drop.closesAt}
                  fulfilmentStartsAt={drop.fulfilmentStartsAt}
                  fulfilmentEndsAt={drop.fulfilmentEndsAt}
                  fulfilmentMode={drop.fulfilmentMode}
                  itemNames={drop.items.map((i) => i.name)}
                />
              </div>
            ),
          }
        : effective === "DRAFT" && canEditDrops
          ? {
              title: "No orders yet",
              description: "This pre-order is still a draft. Open it to start taking orders.",
              action: (
                <Button asChild>
                  <Link href={`/drops/${drop.id}/edit`}>
                    <Pencil aria-hidden />
                    Edit pre-order
                  </Link>
                </Button>
              ),
            }
          : { description: "No orders on this pre-order.", action: newDropAction };
  } else if (sources.length === 0) {
    empty = {
      title: "No orders yet",
      description: `Turn on “${vocab.catalogueOrdersTitle}” in Settings → Online orders, or create a pre-order, to start taking them.`,
      action: newDropAction,
    };
  } else if (activeScope === "menu" && !acceptMenuOrders) {
    empty = {
      title: `No ${vocab.catalogueOrders.toLowerCase()}`,
      description: `Turn on “${vocab.catalogueOrdersTitle}” in Settings → Online orders to start taking them.`,
      action: (
        <Button asChild>
          <Link href="/settings/orders">
            <Settings aria-hidden />
            Online order settings
          </Link>
        </Button>
      ),
    };
  } else if (storeIsLive) {
    empty = {
      title: "No orders yet",
      description: "Share your store link on WhatsApp to get the first one.",
      action: (
        <Button type="button" onClick={shareStore}>
          <Share2 aria-hidden />
          Share store link
        </Button>
      ),
    };
  } else {
    empty = {
      title: "No orders yet",
      description: "None of your pre-orders is taking orders right now.",
      action: newDropAction,
    };
  }

  return (
    <div ref={rootRef} className="mx-auto max-w-3xl scroll-mt-4">
      <BoardHeader
        scope={activeScope}
        sources={sources}
        drops={drops}
        drop={drop}
        effective={effective}
        acceptMenuOrders={acceptMenuOrders}
        menuFulfilmentMode={menuFulfilmentMode}
        storeIsLive={storeIsLive}
        vendorName={vendorName}
        vendorSlug={vendorSlug}
        canChangeMenuStatus={staffRole === "OWNER"}
        menuStatusPending={menuStatusPending}
        onMenuStatus={(next) => void changeAcceptMenuOrders(next)}
        onScope={changeScope}
        vocab={vocab}
      />

      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>

      <section aria-labelledby="summary-h" className="mb-3 sm:mb-4">
        <h2 id="summary-h" className="sr-only">
          Summary
        </h2>
        {/* One line: what came in and what is still to come. Stage counts are on the tabs below. */}
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span>
            <span className="text-muted-foreground">Paid </span>
            <span className="font-mono font-bold tabular-nums">{formatINR(summary.paidPaise)}</span>
          </span>
          <span aria-hidden className="text-muted-foreground">
            ·
          </span>
          <span>
            <span className="text-muted-foreground">To collect </span>
            <span className="font-mono font-bold tabular-nums">{formatINR(summary.pendingPaise)}</span>
          </span>
          {summary.counts.PAYMENT_SUBMITTED > 0 && (
            // Only a buyer's "I've paid" claim is something to check; unpaid UPI orders just wait.
            <button
              type="button"
              onClick={() => changeFilter("new")}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-warning bg-warning/10 px-3 font-semibold text-foreground hover:bg-warning/20 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              <CircleAlert className="h-4 w-4 text-warning" aria-hidden />
              {summary.counts.PAYMENT_SUBMITTED === 1
                ? "1 payment to check"
                : `${summary.counts.PAYMENT_SUBMITTED} payments to check`}
            </button>
          )}
        </p>
        {toCook.length > 0 && <ToPrepareList rows={toCook} vocab={vocab} />}
        {showToMake && (
          <div className="mt-2 flex items-start gap-2" aria-live="polite">
            <h3 className="shrink-0 text-sm font-semibold leading-7">
              {vocab.kind === "food"
                ? activeScope === "all"
                  ? "To make (menu)"
                  : "To make"
                : activeScope === "all"
                  ? "To pack (everyday)"
                  : "To pack"}
            </h3>
            {toMake.length === 0 ? (
              <p className="text-sm leading-7 text-muted-foreground">{vocab.kind === "food" ? "Nothing to make right now." : "Nothing to pack right now."}
              </p>
            ) : (
              <ul className="flex min-w-0 flex-1 flex-wrap gap-1.5" aria-label={vocab.kind === "food" ? "Items to make" : "Items to pack"}>
                {toMake.map((r) => (
                  <li
                    key={r.name}
                    className="inline-flex min-h-7 items-center gap-1.5 rounded-full border bg-background px-2.5 text-sm"
                  >
                    <span className="font-mono font-bold tabular-nums">{r.qty} ×</span>
                    <span>{r.name}</span>
                    {r.free > 0 && <span className="text-muted-foreground">({r.free} free)</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      {/*
        Sticks to the top of the screen while the list scrolls. Phones: five
        segments that all fit at 360px (label over count), so no tab is cut off.
        From md: the pill row as before. aria-label keeps each tab's name
        "Label (count)" in both layouts. One tab stop; arrow keys, Home and End
        move between tabs. The "new orders" button rides along, so an order that
        lands while she is deep in another list is one tap away; so does search,
        an icon at the end of the row until it is opened.
      */}
      <nav
        aria-label="Filter orders"
        className="sticky top-[env(safe-area-inset-top)] z-10 -mx-4 mb-3 border-b bg-background px-4 py-2 md:border-b-0"
      >
        {unseenCount > 0 && (
          <button
            type="button"
            onClick={showNewOrders}
            className="mb-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-md border border-primary bg-primary/10 px-3 text-sm font-semibold hover:bg-primary/20 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            <BellRing className="h-4 w-4 shrink-0" aria-hidden />
            {unseenCount === 1 ? "1 new order" : `${unseenCount} new orders`} — show
          </button>
        )}
        <div className="flex items-start gap-1 md:gap-2">
          <div
            role="tablist"
            aria-label="Order status"
            onKeyDown={onTabKeyDown}
            // Four stage tabs share the row; the search icon (when shown) sits beside them.
            className="grid min-w-0 flex-1 grid-cols-4 gap-0.5 md:flex md:gap-2 md:overflow-x-auto md:p-0.5"
          >
            {BOARD_FILTER_IDS.map((id) => {
              const f = { id, label: boardFilterLabel(id, vocab.kind) };
              const active = filter === f.id;
              return (
                <button
                  key={f.id}
                  ref={(el) => {
                    tabRefs.current[f.id] = el;
                  }}
                  id={`orders-tab-${f.id}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls="orders-list"
                  aria-label={`${f.label} (${counts[f.id]})`}
                  tabIndex={active ? 0 : -1}
                  onClick={() => changeFilter(f.id)}
                  className={cn(
                    "flex min-h-12 min-w-0 flex-col items-center justify-center gap-0.5 rounded-md border py-1 text-center text-xs font-medium leading-tight focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                    "md:min-h-11 md:shrink-0 md:flex-row md:gap-1 md:whitespace-nowrap md:rounded-full md:px-4 md:py-0 md:text-sm",
                    active
                      ? "border-primary bg-primary text-primary-foreground max-md:font-semibold max-md:underline max-md:underline-offset-2"
                      : "border-input bg-background hover:bg-accent",
                  )}
                >
                  <span className="max-w-full break-words">{f.label}</span>
                  <span className="font-mono text-sm font-bold tabular-nums md:hidden">{counts[f.id]}</span>
                  <span className="hidden md:inline">({counts[f.id]})</span>
                </button>
              );
            })}
          </div>
          {showSearch && (
            <Button
              ref={searchToggleRef}
              type="button"
              variant="outline"
              size="icon"
              className="shrink-0 rounded-full max-md:min-h-12 max-md:rounded-md md:h-11 md:w-11"
              aria-label={searchExpanded ? "Close search" : "Search orders"}
              aria-expanded={searchExpanded}
              aria-controls="orders-search"
              onClick={() => (searchExpanded ? closeSearch() : setSearchOpen(true))}
            >
              {searchExpanded ? <X aria-hidden /> : <Search aria-hidden />}
            </Button>
          )}
        </div>
        {showSearch && searchExpanded && (
          <div className="relative mt-2">
            <label htmlFor="orders-search" className="sr-only">
              Search orders
            </label>
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              ref={searchInputRef}
              id="orders-search"
              type="text"
              role="searchbox"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setSelected(EMPTY_SELECTION);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") closeSearch();
              }}
              placeholder="Name, bill number or last 4 of phone"
              className="pl-9"
            />
          </div>
        )}
      </nav>

      <section id="orders-list" role="tabpanel" aria-labelledby={`orders-tab-${filter}`} aria-busy={refreshing}>
        {filter === "preparing" && counts.preparing > 0 && !trimmedQuery && (
          <Button type="button" variant="outline" className="mb-3 w-full sm:w-auto" onClick={() => setHandsFree(true)}>
            <Mic aria-hidden />
            Hands-free: read orders aloud
          </Button>
        )}
        {showHandover && !trimmedQuery && (
          <div role="radiogroup" aria-label="Pickup or delivery" className="mb-3 grid grid-cols-3 gap-1">
            {HANDOVER_FILTERS.map((h) => (
              <RadioOption
                key={h.id}
                size="compact"
                name="orders-handover"
                value={h.id}
                checked={handover === h.id}
                onChange={() => {
                  setHandover(h.id);
                  setSelected(EMPTY_SELECTION);
                }}
                label={
                  <span className="flex flex-wrap items-baseline justify-center gap-x-1 leading-tight">
                    {h.label} <span className="font-mono tabular-nums">({filterByHandover(inFilter, h.id).length})</span>
                  </span>
                }
              />
            ))}
          </div>
        )}
        {trimmedQuery && visible.length > 0 && (
          <p className="mb-2 text-sm text-muted-foreground" role="status">
            {visible.length === 1 ? "1 order matches" : `${visible.length} orders match`}, from every tab.
          </p>
        )}
        {visible.length === 0 ? (
          <EmptyState
            title={empty.title}
            description={empty.description}
            action={empty.action}
            role={empty.live ? "status" : undefined}
          />
        ) : (
          <>
            {selectableVisible.length > 1 && (
              <div className="mb-2 flex items-center">
                <label className="inline-flex min-h-11 cursor-pointer items-center gap-3 rounded-md pr-3 text-sm font-medium focus-within:ring-2 focus-within:ring-ring">
                  <span className="inline-flex min-h-11 min-w-11 items-center justify-center">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      className="h-5 w-5 cursor-pointer accent-primary"
                      checked={allSelected}
                      onChange={toggleSelectAll}
                      disabled={bulkPending !== null}
                    />
                  </span>
                  {allSelected ? "Unselect all" : "Select all"} ({selectableVisible.length})
                </label>
              </div>
            )}
            {/* One list per group (On the way, Cancelled …); search results stay one list across tabs. */}
            <div className="flex flex-col gap-5">
              {sections.map((section) => (
                <section
                  key={section.id}
                  aria-labelledby={section.showHeading ? `orders-section-${section.id}` : undefined}
                  className="flex flex-col gap-2"
                >
                  {section.showHeading && (
                    <h2
                      id={`orders-section-${section.id}`}
                      className="text-sm font-semibold text-muted-foreground"
                    >
                      {section.heading} <span className="font-mono tabular-nums">({section.orders.length})</span>
                    </h2>
                  )}
                  <ul className="flex flex-col gap-3">
                    {section.orders.map((o) => (
                      <li key={o.id}>
                        <OrderCard
                          order={o}
                          vendorName={vendorName}
                          riders={riders}
                          frozen={isFrozen(o)}
                          source={sourceOf(o)}
                          isNew={newIds.has(o.id)}
                          pendingAction={pending?.orderId === o.id ? pending.action : null}
                          onAction={runAction}
                          canRefund={staffRole !== "CASHIER"}
                          selectable={isBulkSelectable(o, isFrozen(o))}
                          selected={activeSelected.has(o.id)}
                          onToggleSelect={toggleSelect}
                          locked={bulkPending !== null}
                          storeKind={vocab.kind}
                        />
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </>
        )}
        {activeSelected.size > 0 && (
          <BulkActionBar
            selectedCount={activeSelected.size}
            counts={bulkCounts}
            pending={bulkPending}
            targetsFor={targetsFor}
            onRun={(a) => void runBulk(a)}
            onClear={() => setSelected(EMPTY_SELECTION)}
          />
        )}
      </section>

      {handsFree !== null && (
        <HandsFreeDialog
          open={handsFree}
          onOpenChange={setHandsFree}
          voiceLang={voiceLang}
          orders={scoped}
          drops={drops}
          isFrozen={isFrozen}
          onAction={runAction}
        />
      )}

      {/* The bulk bar takes this spot while orders are selected. */}
      {activeSelected.size === 0 && (
        <div
          role="group"
          aria-label="Live updates"
          className="sticky bottom-[var(--app-bottom-inset,0px)] z-10 -mx-4 mt-4 flex items-center gap-1 border-t bg-background px-4 py-1 md:gap-2"
        >
          {lastChecked ? (
            <span className="min-w-0 text-xs leading-tight text-muted-foreground">
              Last checked {formatIstTime(lastChecked)}
            </span>
          ) : null}
          <BoardInfoHint label="How new orders are checked">
            <p>{pollNote}</p>
          </BoardInfoHint>
          <div className="ml-auto flex shrink-0 items-center gap-1 md:gap-2">
            <Button
              type="button"
              variant="ghost"
              className="min-w-11 px-2 md:px-3"
              onClick={() => void refresh({ manual: true })}
              disabled={refreshing}
              aria-busy={refreshing}
              aria-label="Refresh"
            >
              {refreshing ? (
                <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
              ) : (
                <RefreshCw aria-hidden />
              )}
              <span className="hidden md:inline">Refresh</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="min-w-11 px-2 md:px-3"
              onClick={toggleSound}
              aria-pressed={soundOn}
              aria-label={soundLabel}
              data-sound-toggle
            >
              {soundOn || soundPending ? <Volume2 aria-hidden /> : <VolumeX aria-hidden />}
              <span className="hidden md:inline">{soundLabel}</span>
            </Button>
            <PushAlertsBarButton />
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The board's one header: the title, the status and "Show" picker, Share and
 * the "⋯" menu, then the details of a drop when one is showing. Share and "⋯"
 * follow the scope: a drop offers Edit, its prep sheet and its own sharing.
 */
function BoardHeader({
  scope,
  sources,
  drops,
  drop,
  effective,
  acceptMenuOrders,
  menuFulfilmentMode,
  storeIsLive,
  vendorName,
  vendorSlug,
  canChangeMenuStatus,
  menuStatusPending,
  onMenuStatus,
  onScope,
  vocab,
}: {
  scope: BoardScope;
  sources: BoardScope[];
  drops: BoardDrop[];
  drop: BoardDrop | null;
  effective: EffectiveDropStatus | null;
  acceptMenuOrders: boolean;
  menuFulfilmentMode: FulfilmentMode;
  storeIsLive: boolean;
  vendorName: string;
  vendorSlug: string;
  canChangeMenuStatus: boolean;
  menuStatusPending: boolean;
  onMenuStatus: (accepting: boolean) => void;
  onScope: (scope: BoardScope) => void;
  vocab: StoreVocabulary;
}) {
  const hasPicker = sources.length > 1;
  const isMenu = !drop && scope === "menu";
  const scopeNote = drop ? null : isMenu ? catalogueBoardScope(vocab) : allBoardScope(vocab);
  const overflowLinks: OverflowLink[] = [
    ...(drop
      ? [
          { label: "Edit", href: `/drops/${drop.id}/edit`, icon: Pencil },
          {
            label: vocab.prepSheet,
            href: `/drops/${drop.id}/prep`,
            icon: vocab.kind === "food" ? ChefHat : PackageCheck,
          },
        ]
      : []),
    // Every order handed over on one day, pre-orders and menu orders together (lib/dispatch-day.ts).
    { label: `${vocab.prepSheet} for a day`, href: "/orders/prep", icon: CalendarDays },
    { label: "Order settings", href: "/settings/orders", icon: Settings },
  ];
  // A drop is shared while it takes orders; otherwise the store, while its menu does.
  const shareDrop =
    drop && effective === "OPEN"
      ? {
          id: drop.id,
          title: drop.title,
          closesAt: drop.closesAt,
          fulfilmentStartsAt: drop.fulfilmentStartsAt,
          fulfilmentEndsAt: drop.fulfilmentEndsAt,
          fulfilmentMode: drop.fulfilmentMode,
          itemNames: drop.items.map((i) => i.name),
        }
      : null;

  return (
    <header className="mb-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
        <div className="flex min-w-0 items-center gap-1">
          <h1 className="font-display text-xl font-bold text-foreground md:text-2xl">Orders</h1>
          {scopeNote ? (
            <BoardInfoHint label="About this list">
              <p>{scopeNote}</p>
            </BoardInfoHint>
          ) : null}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2 md:order-last md:ml-0">
          <BoardShareMenu
            key={shareDrop?.id ?? "store"}
            vendorName={vendorName}
            vendorSlug={vendorSlug}
            drop={shareDrop}
            shareStore={!drop && acceptMenuOrders}
            storeIsLive={storeIsLive}
          />
          <BoardOverflowMenu links={overflowLinks} />
        </div>
        {isMenu || hasPicker ? (
          <div className="flex min-w-0 basis-full items-center gap-2 md:ml-auto md:basis-auto">
            {isMenu ? (
              <MenuStatusPill
                accepting={acceptMenuOrders}
                modeLabel={MENU_MODE_LABEL[menuFulfilmentMode]}
                canChange={canChangeMenuStatus}
                pending={menuStatusPending}
                onChange={onMenuStatus}
              />
            ) : null}
            {hasPicker ? (
              <BoardScopePicker
                scope={scope}
                showMenu={sources.includes("menu")}
                drops={drops}
                onScope={onScope}
                catalogueOrders={vocab.catalogueOrders}
              />
            ) : null}
          </div>
        ) : null}
      </div>
      {drop && effective ? <DropDetails drop={drop} effective={effective} named={hasPicker} /> : null}
    </header>
  );
}

function DropDetails({
  drop,
  effective,
  named,
}: {
  drop: BoardDrop;
  effective: EffectiveDropStatus;
  /** The picker already names the drop; without one, say it here. */
  named: boolean;
}) {
  const now = new Date();
  const closesAt = new Date(drop.closesAt);
  const fStart = new Date(drop.fulfilmentStartsAt);
  const fEnd = new Date(drop.fulfilmentEndsAt);
  // Status, cut-off and handover share one wrapping row ("Thu 26 Nov · 5–9 pm", the
  // board's window wording), so on a phone they take two short lines, not four.
  return (
    <div className="mt-2">
      {!named && <h2 className="mb-1 min-w-0 break-words text-base font-semibold text-foreground">{drop.title}</h2>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
        <span
          className={cn(STATUS_BADGE, effective === "OPEN" ? "border-primary bg-primary/10" : "border-border bg-muted")}
        >
          {dropStateLabel(drop, now)}
        </span>
        <dl className="contents">
          <div>
            <dt className="inline font-medium text-foreground">Closes: </dt>
            <dd className="inline">
              {formatRelativeIstDay(closesAt, now)}, {formatIstTime(closesAt)}
            </dd>
          </div>
          <div>
            <dt className="inline font-medium text-foreground">
              {drop.fulfilmentMode === "PICKUP" ? "Pickup" : drop.fulfilmentMode === "DELIVERY" ? "Delivery" : "Delivery / pickup"}:{" "}
            </dt>
            <dd className="inline">{formatWindowWithDay(fStart, fEnd, now)}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

/**
 * What the orders add up to ("To cook: Ragi Laddu 3 · Gulab Jamun 2/20 …"). It grows
 * with every item on the drop, and on a phone it sat above the tabs and pushed the
 * first order off the screen. So below md it is one summary row ("To cook · 5 dishes,
 * 15 in all") that opens the list; from md the list is always shown. The switch is
 * CSS only, so nothing remounts.
 */
function ToPrepareList({ rows, vocab }: { rows: PrepRow[]; vocab: StoreVocabulary }) {
  const [open, setOpen] = useState(false);
  const total = rows.reduce((sum, r) => sum + r.qtyOrdered, 0);
  return (
    <div className="mt-1 md:mt-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="to-prepare-list"
        onClick={() => setOpen((v) => !v)}
        className="-mx-2 flex min-h-11 w-[calc(100%+1rem)] items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring md:hidden"
      >
        <span className="min-w-0 flex-1">
          <span className="font-medium text-foreground">{vocab.toPrepare}</span>
          <span className="text-muted-foreground">
            {" "}
            · {countItems(vocab, rows.length)}, {total} in all
          </span>
        </span>
        <ChevronDown
          className={cn("h-5 w-5 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
          aria-hidden
        />
      </button>
      <p id="to-prepare-list" className={cn("text-sm text-muted-foreground", !open && "max-md:hidden")}>
        <span className="font-medium text-foreground max-md:hidden">{vocab.toPrepare}: </span>
        {rows
          .map(
            (p) =>
              `${p.name} ${p.qtyOrdered}${p.maxQty !== null ? `/${p.maxQty}` : ""}${p.qtyFree > 0 ? ` (${p.qtyFree} free)` : ""}`,
          )
          .join(" · ")}
      </p>
    </div>
  );
}
