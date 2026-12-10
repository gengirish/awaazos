import { AlertTriangle, CalendarDays, ChevronLeft, ChevronRight, Download } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PrintButton } from "@/components/drops/orders/PrintButton";
import { HandoverTable, PackingSlips, TotalsTable, WhoGetsWhat } from "@/components/drops/prep/PrepSheetParts";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { dayProducts, istDayBounds, istDayOf, parseDispatchDay, shiftDay } from "@/lib/dispatch-day";
import { loadDispatchDay } from "@/lib/dispatch-day-server";
import { groupByFulfilment, ordersToPack, type BoardOrder } from "@/lib/drops-board";
import {
  formatIstDate,
  formatIstDayLabel,
  formatIstTime,
  formatIstTimeRange,
  formatRelativeIstDay,
} from "@/lib/drops-time";
import { ORDER_EXPORT_MAX_DAYS } from "@/lib/order-export";
import { AuthError, requireVendorRole, staffRoleAtLeast } from "@/lib/rbac";
import { storeVocabulary } from "@/lib/store-vocabulary";
import { BRAND_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";

/**
 * Prep sheet for one day (rules in lib/dispatch-day.ts): every storefront order
 * handed over that day, pre-orders and menu orders together. A print sheet, not
 * a second orders board: its only action is "Copy for rider".
 */
export async function generateMetadata() {
  try {
    const ctx = await requireVendorRole("CASHIER");
    return { title: `${storeVocabulary(ctx.vendor.stallType).prepSheet} for a day · ${BRAND_NAME}` };
  } catch {
    return { title: `Prep sheet for a day · ${BRAND_NAME}` };
  }
}

type Props = { searchParams: Promise<{ date?: string | string[] }> };

const linkClass =
  "inline-flex min-h-11 items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline";

export default async function DayPrepPage(props: Props) {
  let ctx: Awaited<ReturnType<typeof requireVendorRole>>;
  try {
    ctx = await requireVendorRole("CASHIER");
  } catch (e) {
    if (e instanceof AuthError) redirect("/sign-in");
    throw e;
  }

  const sp = await props.searchParams;
  const now = new Date();
  const today = istDayOf(now);
  const day = parseDispatchDay(typeof sp.date === "string" ? sp.date : null) ?? today;
  const data = await loadDispatchDay(ctx.vendor.id, day, now);

  const vocab = storeVocabulary(ctx.vendor.stallType);
  const food = vocab.kind === "food";
  // Oldest first (the loader's order): first come, first packed.
  const packing = ordersToPack(data.orders);
  const { delivery, pickup } = groupByFulfilment(packing);
  const byItem = dayProducts(packing, data.products);
  const menuOrders = packing.filter((o) => !o.dropId).length;
  const dropTitle = new Map(data.drops.map((d) => [d.id, d.title]));
  const dayStart = istDayBounds(day).start;
  const prev = shiftDay(day, -1);
  const next = shiftDay(day, 1);
  const prevLabel = formatRelativeIstDay(istDayBounds(prev).start, now);
  const nextLabel = formatRelativeIstDay(istDayBounds(next).start, now);

  const sources = [
    ...data.drops.map((d) => d.title),
    ...(menuOrders > 0 ? [`${menuOrders} ${menuOrders === 1 ? vocab.catalogueOrder : vocab.catalogueOrders}`.toLowerCase()] : []),
  ];
  const openDrops = data.drops.filter((d) => d.effectiveStatus === "OPEN" || d.effectiveStatus === "SCHEDULED");
  const menuStillComing = data.acceptMenuOrders && day >= today;
  const pickupNotes = data.drops.filter((d) => d.pickupNote);
  // The file leaves the device: managers and owners only, as the route checks (lib/order-export.ts).
  const canExport = staffRoleAtLeast(ctx.staff.role, "MANAGER");
  const exportPath = "/api/storefront-orders/export";

  function sourceOf(o: BoardOrder): string | null {
    if (o.dropId) return dropTitle.get(o.dropId) ?? null;
    if (!o.fulfilAt) return vocab.catalogueOrder;
    const from = new Date(o.fulfilAt);
    const when = o.fulfilUntil ? formatIstTimeRange(from, new Date(o.fulfilUntil)) : formatIstTime(from);
    return `${vocab.catalogueOrder} · ${when}`;
  }

  return (
    <main id="main" className="bg-background p-4 pb-16 text-foreground md:p-6 print:p-0">
      <div className="mx-auto max-w-3xl print:max-w-none">
        <nav aria-label="Breadcrumb" className="mb-3 flex flex-wrap items-center justify-between gap-2 print:hidden">
          <Link href="/orders" className={linkClass}>
            ← Back to orders
          </Link>
          <PrintButton />
        </nav>

        <header className="mb-4">
          <h1 className="font-display text-2xl font-bold">
            {vocab.prepSheet} · {formatIstDayLabel(dayStart)}
          </h1>
          <p className="text-sm text-muted-foreground print:text-foreground">
            {ctx.vendor.name} · {formatIstDate(dayStart)} · {packing.length} {packing.length === 1 ? "order" : "orders"}
            {sources.length > 0 ? ` · ${sources.join(", ")}` : ""} · printed {formatIstDate(now)} {formatIstTime(now)}
          </p>
        </header>

        <nav
          aria-label="Choose a day"
          className="mb-4 flex flex-wrap items-end justify-between gap-x-4 gap-y-2 rounded-md border p-3 print:hidden"
        >
          <div className="flex flex-wrap items-center gap-x-4">
            <Link href={`/orders/prep?date=${prev}`} className={linkClass} aria-label={`Previous day, ${prevLabel}`}>
              <ChevronLeft className="h-4 w-4" aria-hidden />
              {prevLabel}
            </Link>
            {day !== today && (
              <Link href={`/orders/prep?date=${today}`} className={linkClass}>
                Today
              </Link>
            )}
            <Link href={`/orders/prep?date=${next}`} className={linkClass} aria-label={`Next day, ${nextLabel}`}>
              {nextLabel}
              <ChevronRight className="h-4 w-4" aria-hidden />
            </Link>
          </div>
          <form method="get" action="/orders/prep" className="flex items-end gap-2">
            <div>
              <label htmlFor="prep-date" className="block text-xs font-medium text-muted-foreground">
                Day
              </label>
              <Input id="prep-date" type="date" name="date" defaultValue={day} required className="w-auto" />
            </div>
            <Button type="submit" variant="outline">
              Show
            </Button>
          </form>
        </nav>

        {canExport && (
          <section aria-labelledby="export-h" className="mb-4 rounded-md border p-3 print:hidden">
            <h2 id="export-h" className="text-sm font-semibold">
              Download for Excel
            </h2>
            <p className="text-xs text-muted-foreground">
              A row for each {vocab.item} in each order, for Excel or Google Sheets: each customer&apos;s name, area and the last 4 digits of
              their phone. Up to {ORDER_EXPORT_MAX_DAYS} days at a time.
            </p>
            <div className="mt-1 flex flex-wrap items-end gap-x-4 gap-y-2">
              <a href={`${exportPath}?from=${day}`} download className={linkClass}>
                <Download className="h-4 w-4" aria-hidden />
                This day&apos;s orders
              </a>
              <form method="get" action={exportPath} className="flex flex-wrap items-end gap-2">
                <div>
                  <label htmlFor="export-from" className="block text-xs font-medium text-muted-foreground">
                    From
                  </label>
                  <Input id="export-from" type="date" name="from" defaultValue={day} required className="w-auto" />
                </div>
                <div>
                  <label htmlFor="export-to" className="block text-xs font-medium text-muted-foreground">
                    To
                  </label>
                  <Input id="export-to" type="date" name="to" defaultValue={shiftDay(day, 6)} required className="w-auto" />
                </div>
                <Button type="submit" variant="outline">
                  Download these days
                </Button>
              </form>
            </div>
          </section>
        )}

        {(openDrops.length > 0 || menuStillComing) && packing.length > 0 && (
          <div
            role="note"
            className="mb-4 flex gap-2 rounded-md border border-amber-500/60 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-100 print:border-foreground print:bg-transparent print:text-foreground"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <p>
              <span className="font-semibold">Orders can still change.</span>{" "}
              {openDrops
                .map((d) => `${d.title} takes orders until ${formatIstDate(new Date(d.closesAt))}, ${formatIstTime(new Date(d.closesAt))}.`)
                .join(" ")}
              {menuStillComing ? ` ${vocab.catalogueOrders} for this day can still come in.` : ""}
            </p>
          </div>
        )}

        {data.truncated && (
          <p role="note" className="mb-4 text-sm font-medium">
            Showing the first {data.orders.length} orders of this day.
          </p>
        )}

        {packing.length === 0 ? (
          <EmptyState
            icon={CalendarDays}
            title="No orders to hand over on this day"
            description={`Pre-orders count on the day their pickup or delivery starts; ${vocab.catalogueOrders.toLowerCase()} on the day the customer chose, or the day they ordered if they chose no time.`}
          />
        ) : (
          <>
            <section aria-labelledby="cook-h" className="mb-6 break-inside-avoid">
              <h2 id="cook-h" className="border-b pb-1 text-lg font-bold">
                1. {food ? "Cook list" : "Item totals"}
              </h2>
              <TotalsTable showCapacity={false} rows={byItem} />
            </section>

            <section aria-labelledby="who-h" className="mb-6 print:break-before-page">
              <h2 id="who-h" className="border-b pb-1 text-lg font-bold">
                2. Who gets what
              </h2>
              <WhoGetsWhat rows={byItem} />
            </section>

            <section aria-labelledby="pack-h" className="mb-6 print:break-before-page">
              <h2 id="pack-h" className="border-b pb-1 text-lg font-bold">
                3. {food ? "Packing list" : "Order by order"}
              </h2>
              <PackingSlips orders={packing} sourceOf={sourceOf} />
            </section>

            <section aria-labelledby="handover-h" className="print:break-before-page">
              <h2 id="handover-h" className="border-b pb-1 text-lg font-bold">
                4. Delivery / pickup list
              </h2>
              {delivery.length > 0 && (
                <HandoverTable title="Delivery" orders={delivery} showAddress vendorName={ctx.vendor.name} />
              )}
              {pickup.length > 0 && (
                <>
                  {pickupNotes.map((d) => (
                    <p key={d.id} className="mt-3 text-sm">
                      <span className="font-semibold">Pickup point{pickupNotes.length > 1 ? ` (${d.title})` : ""}: </span>
                      {d.pickupNote}
                    </p>
                  ))}
                  <HandoverTable title="Pickup" orders={pickup} showAddress={false} vendorName={ctx.vendor.name} />
                </>
              )}
            </section>
          </>
        )}
      </div>
    </main>
  );
}
