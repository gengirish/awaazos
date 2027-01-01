/**
 * The reads behind a spoken entry: an expense, stock bought, a price, an offer
 * (rules in lib/voice-entry.ts). Reads only, tenant-scoped; saving is the seller's tap
 * on the proposal, through the expense's, item's or offer's own route.
 */

import type { StaffRole, StallType } from "@prisma/client";

import { istDayOf, shiftDay } from "@/lib/dispatch-day";
import { effectiveDropStatus } from "@/lib/drops";
import { vendorCostMethod } from "@/lib/expense-server";
import { canSeeCost } from "@/lib/item-cost";
import { dropBlocksArchive, ON_MENU } from "@/lib/menu-archive";
import { withStockLeft } from "@/lib/menu-stock-server";
import { offerIsLive } from "@/lib/offers";
import { prisma } from "@/lib/prisma";
import { storeKind } from "@/lib/store-vocabulary";
import { matchSpokenItem, MAX_CHOICES, type ReplyLang, type VoiceActionAnswer } from "@/lib/voice-action";
import { normalisePhrase } from "@/lib/voice-command";
import {
  entryScreen,
  managersOnly,
  proposeBought,
  proposeExpense,
  proposeOfferStart,
  proposeOfferSwitch,
  proposePrice,
  type EntryContext,
  type EntryItem,
  type VoiceEntryCommand,
} from "@/lib/voice-entry";

/** The items a spoken name could mean. The first few are read in full; `total` is how many matched. */
async function findItems(
  vendorId: string,
  names: readonly string[],
  now: Date,
): Promise<{ items: EntryItem[]; exact: boolean }> {
  const rows = await prisma.menuItem.findMany({
    where: { vendorId, ...ON_MENU },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      name: true,
      aliases: true,
      priceInPaise: true,
      stockQty: true,
      stockCountedAt: true,
      lowStockAt: true,
      variants: { select: { priceInPaise: true } },
    },
  });
  const match = matchSpokenItem(names, rows, normalisePhrase);
  const found = match.items.slice(0, MAX_CHOICES);
  if (found.length === 0) return { items: [], exact: false };
  const [stocked, drops] = await Promise.all([
    withStockLeft(prisma, vendorId, found, now),
    prisma.drop.findMany({
      where: {
        vendorId,
        status: "OPEN",
        closesAt: { gt: now },
        items: { some: { menuItemId: { in: found.map((i) => i.id) } } },
      },
      select: { status: true, opensAt: true, closesAt: true, items: { select: { menuItemId: true } } },
    }),
  ]);
  const inDrop = new Set(
    drops.filter((d) => dropBlocksArchive(effectiveDropStatus(d, now))).flatMap((d) => d.items.map((i) => i.menuItemId)),
  );
  return {
    exact: match.exact,
    items: stocked.map((i) => ({
      id: i.id,
      name: i.name,
      pricePaise: i.priceInPaise,
      hasSizes: i.variants.length > 0,
      sizesHavePrices: i.variants.some((v) => v.priceInPaise !== null),
      stockLeft: i.stockLeft,
      inOpenDrop: inDrop.has(i.id),
    })),
  };
}

/**
 * What a spoken entry would save, for the seller to confirm.
 * `exactNameOnly`: the name came from a phrase pattern, so it is trusted only when it is
 * an item's or offer's own name; otherwise null (ask Claude).
 */
export async function proposeVoiceEntry(
  who: { vendor: { id: string; stallType: StallType | null }; role: StaffRole },
  command: VoiceEntryCommand,
  lang: ReplyLang,
  opts: { now?: Date; exactNameOnly?: boolean } = {},
): Promise<VoiceActionAnswer | null> {
  if (!canSeeCost(who.role)) return managersOnly(entryScreen(command), lang);
  const now = opts.now ?? new Date();
  const vendorId = who.vendor.id;
  const today = istDayOf(now);
  const context = async (): Promise<EntryContext> => ({
    lang,
    store: storeKind(who.vendor.stallType),
    method: await vendorCostMethod(prisma, who.vendor),
    today,
    yesterday: shiftDay(today, -1),
    tomorrow: shiftDay(today, 1),
  });

  switch (command.kind) {
    case "expense":
      return proposeExpense(command, await context());
    case "bought": {
      const [ctx, match] = await Promise.all([context(), findItems(vendorId, command.names, now)]);
      if (opts.exactNameOnly && !match.exact) return null;
      return proposeBought(command, match, ctx);
    }
    case "price_change": {
      const match = await findItems(vendorId, command.names, now);
      if (opts.exactNameOnly && !match.exact) return null;
      return proposePrice(command.pricePaise, match.items, lang);
    }
    case "offer_start": {
      const [ctx, match, offers] = await Promise.all([
        context(),
        command.names ? findItems(vendorId, command.names, now) : null,
        prisma.offer.findMany({
          where: { vendorId, isActive: true },
          select: { isActive: true, startsAt: true, endsAt: true, discountType: true },
        }),
      ]);
      if (opts.exactNameOnly && match && !match.exact) return null;
      return proposeOfferStart(command, match?.items ?? null, offers.some((o) => offerIsLive(o, now)), ctx);
    }
    case "offer_switch": {
      const offers = await prisma.offer.findMany({
        where: { vendorId },
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true, isActive: true, startsAt: true, endsAt: true },
      });
      const match =
        command.names.length > 0
          ? matchSpokenItem(command.names, offers.map((o) => ({ ...o, aliases: [] })), normalisePhrase)
          : { items: offers, exact: true };
      if (opts.exactNameOnly && !match.exact) return null;
      return proposeOfferSwitch(command, match.items, now, lang);
    }
  }
}
