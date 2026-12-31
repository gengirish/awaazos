/**
 * The reads behind voice commands. Each figure comes from the loader its own
 * screen uses, so a spoken answer and the screen don't disagree. Tenant-scoped,
 * read on request, nothing written, no timer.
 */

import { getIstTodayStart } from "@/lib/billing-period";
import { dayProducts, istDayOf, shiftDay } from "@/lib/dispatch-day";
import { loadDispatchDay } from "@/lib/dispatch-day-server";
import { countByFilter, ordersToPack, type BoardOrder } from "@/lib/drops-board";
import { loadOrdersBoard, ordersBoardWhere } from "@/lib/drops-board-server";
import { prisma } from "@/lib/prisma";
import type { VoiceFacts, VoiceQuestionCommand } from "@/lib/voice-command";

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
