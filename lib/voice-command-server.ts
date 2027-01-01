/**
 * The reads behind voice commands. Each figure comes from the loader its own
 * screen uses, so a spoken answer and the screen don't disagree. Tenant-scoped,
 * read on request, nothing written, no timer.
 * `proposeVoiceAction` finds what a change is about; saving it is the seller's tap
 * on the proposal, through the order's or item's own route (lib/voice-action.ts).
 */

import { getIstTodayStart } from "@/lib/billing-period";
import { dayProducts, istDayOf, shiftDay } from "@/lib/dispatch-day";
import { loadDispatchDay } from "@/lib/dispatch-day-server";
import { effectiveDropStatus } from "@/lib/drops";
import { countByFilter, isDropFrozen, ordersToPack, type BoardOrder } from "@/lib/drops-board";
import { loadOrdersBoard, ordersBoardWhere } from "@/lib/drops-board-server";
import { dropBlocksArchive, ON_MENU } from "@/lib/menu-archive";
import { withStockLeft } from "@/lib/menu-stock-server";
import { prisma } from "@/lib/prisma";
import {
  matchSpokenItem,
  MAX_CHOICES,
  proposeItemChange,
  proposeOrderStep,
  type ReplyLang,
  type VoiceActionAnswer,
  type VoiceActionCommand,
} from "@/lib/voice-action";
import { normalisePhrase, type VoiceFacts, type VoiceQuestionCommand } from "@/lib/voice-command";

type CountedOrder = Pick<BoardOrder, "createdAt" | "displayState" | "bucket" | "paymentStatus">;

/** Orders the board counts: not cancelled, not lapsed, not still waiting for an online payment. */
function isLive(o: Pick<BoardOrder, "displayState" | "bucket">): boolean {
  return o.bucket !== "awaiting_online" && o.displayState !== "CANCELLED" && o.displayState !== "EXPIRED";
}

/** Live orders placed on the IST day of `now`. */
export function countPlacedToday(orders: readonly CountedOrder[], now: Date): number {
  const today = istDayOf(now);
  return orders.filter((o) => isLive(o) && istDayOf(new Date(o.createdAt)) === today).length;
}

/** How many orders make up the board's "To collect" (`summarizeOrders`). */
export function countToCollect(orders: readonly CountedOrder[]): number {
  return orders.filter((o) => isLive(o) && o.paymentStatus !== "PAID").length;
}

export async function loadVoiceFacts(
  vendorId: string,
  command: VoiceQuestionCommand,
  now: Date = new Date(),
): Promise<VoiceFacts> {
  if (command.kind === "to_prepare") {
    const today = istDayOf(now);
    const ymd = command.day === "tomorrow" ? shiftDay(today, 1) : today;
    const data = await loadDispatchDay(vendorId, ymd, now);
    const items = dayProducts(ordersToPack(data.orders), data.products).map(({ name, qty }) => ({ name, qty }));
    return { kind: "to_prepare", day: command.day, ymd, items };
  }
  if (command.kind === "sales_today") {
    const day = await prisma.dailySummary.findUnique({
      where: { vendorId_date: { vendorId, date: getIstTodayStart(now) } },
      select: { totalRevenuePaise: true },
    });
    return { kind: "sales_today", paise: day?.totalRevenuePaise ?? 0 };
  }

  const { orders, summary } = await loadOrdersBoard(vendorId, { now });
  if (command.kind === "to_collect") {
    return { kind: "to_collect", orders: countToCollect(orders), paise: summary.pendingPaise };
  }
  const counts = countByFilter(orders);
  if (command.kind === "orders_waiting") {
    return { kind: "orders_waiting", toAccept: counts.new, toMake: counts.preparing, toHandOver: counts.ready };
  }
  return { kind: "orders_today", count: countPlacedToday(orders, now), toAccept: counts.new };
}

/**
 * What a spoken change would do, for the seller to confirm. Reads only.
 * `exactItemOnly`: the item came from a phrase pattern, so it is trusted only when it
 * is an item's name or alias; otherwise null (ask Claude).
 */
export async function proposeVoiceAction(
  vendorId: string,
  command: VoiceActionCommand,
  lang: ReplyLang,
  opts: { now?: Date; exactItemOnly?: boolean } = {},
): Promise<VoiceActionAnswer | null> {
  const now = opts.now ?? new Date();
  if (command.kind === "order_step") {
    const { orders, drops } = await loadOrdersBoard(vendorId, { now });
    const frozen = new Set(drops.filter((d) => isDropFrozen(d.status)).map((d) => d.id));
    return proposeOrderStep(command, orders, (dropId) => dropId !== null && frozen.has(dropId), lang);
  }

  const rows = await prisma.menuItem.findMany({
    where: { vendorId, ...ON_MENU },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      name: true,
      aliases: true,
      isAvailable: true,
      stockQty: true,
      stockCountedAt: true,
      lowStockAt: true,
      _count: { select: { variants: true } },
    },
  });
  const match = matchSpokenItem(command.names, rows, normalisePhrase);
  if (opts.exactItemOnly && !match.exact) return null;
  const found = match.items.slice(0, MAX_CHOICES);
  const ids = found.map((i) => i.id);
  const [stocked, drops] = await Promise.all([
    withStockLeft(prisma, vendorId, found, now),
    command.change.type === "sold_out" && ids.length > 0
      ? prisma.drop.findMany({
          where: { vendorId, status: "OPEN", closesAt: { gt: now }, items: { some: { menuItemId: { in: ids } } } },
          select: { status: true, opensAt: true, closesAt: true, items: { select: { menuItemId: true } } },
        })
      : [],
  ]);
  const inDrop = new Set(
    drops.filter((d) => dropBlocksArchive(effectiveDropStatus(d, now))).flatMap((d) => d.items.map((i) => i.menuItemId)),
  );
  return proposeItemChange(
    command.change,
    stocked.map((i) => ({
      id: i.id,
      name: i.name,
      isAvailable: i.isAvailable,
      hasSizes: i._count.variants > 0,
      stockLeft: i.stockLeft,
      inOpenDrop: inDrop.has(i.id),
    })),
    lang,
  );
}

/** Names on the board now, only to take them out of a transcript (`scrubTranscript`). Never returned or logged. */
export async function loadBuyerNames(vendorId: string, now: Date = new Date()): Promise<(string | null)[]> {
  const rows = await prisma.transaction.findMany({
    where: { ...ordersBoardWhere(vendorId, now), customerName: { not: null } },
    distinct: ["customerName"],
    take: 500,
    select: { customerName: true },
  });
  return rows.map((r) => r.customerName);
}
