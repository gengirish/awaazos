import { AlertTriangle } from "lucide-react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { PrintButton } from "@/components/drops/orders/PrintButton";
import { HandoverTable, PackingSlips, TotalsTable, WhoGetsWhat } from "@/components/drops/prep/PrepSheetParts";
import { dayProducts, istDayOf } from "@/lib/dispatch-day";
import { dropOrdersHref, groupByFulfilment, ordersToPack } from "@/lib/drops-board";
import { loadDropBoard } from "@/lib/drops-board-server";
import { formatIstDate, formatIstTime } from "@/lib/drops-time";
import { AuthError, requireVendorRole } from "@/lib/rbac";
import { storeVocabulary } from "@/lib/store-vocabulary";
import { BRAND_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";

/** "Prep sheet" for a kitchen, "Packing list" for any other store; the membership read is request-cached. */
export async function generateMetadata() {
  try {
    const ctx = await requireVendorRole("CASHIER");
    return { title: `${storeVocabulary(ctx.vendor.stallType).prepSheet} · ${BRAND_NAME}` };
  } catch {
    return { title: `Prep sheet · ${BRAND_NAME}` };
  }
}

type Props = { params: Promise<{ id: string }> };

export default async function DropPrepPage(props: Props) {
  const params = await props.params;
  let ctx: Awaited<ReturnType<typeof requireVendorRole>>;
  try {
    ctx = await requireVendorRole("CASHIER");
  } catch (e) {
    if (e instanceof AuthError) redirect("/sign-in");
    throw e;
  }

  const board = await loadDropBoard(ctx.vendor.id, params.id);
  if (!board) notFound();

  const { drop, prep } = board;
  const vocab = storeVocabulary(ctx.vendor.stallType);
  const food = vocab.kind === "food";
  // Oldest first for packing — first come, first packed.
  const packing = ordersToPack(board.orders).slice().reverse();
  const { delivery, pickup } = groupByFulfilment(packing);
  const cook = prep.filter((p) => p.qtyOrdered > 0);
  // The pre-order's own item order (category left out, so sortOrder alone decides).
  const byItem = dayProducts(
    packing,
    drop.items.map((i, index) => ({
      id: i.menuItemId,
      name: i.name,
      emoji: i.emoji,
      category: null,
      sortOrder: index,
      sizes: i.sizes,
    })),
  );
  const fStart = new Date(drop.fulfilmentStartsAt);
  const fEnd = new Date(drop.fulfilmentEndsAt);
  // Past the cut-off the list is final by itself; there is nothing to lock.
  const stillOpen = drop.effectiveStatus === "OPEN" || drop.effectiveStatus === "SCHEDULED";

  return (
    <main id="main" className="bg-background p-4 pb-16 text-foreground md:p-6 print:p-0">
      <div className="mx-auto max-w-3xl print:max-w-none">
        <nav aria-label="Breadcrumb" className="mb-3 flex flex-wrap items-center justify-between gap-2 print:hidden">
          <Link
            href={dropOrdersHref(drop.id)}
            className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            ← Back to orders
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/orders/prep?date=${istDayOf(fStart)}`}
              className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              All orders that day →
            </Link>
            <PrintButton />
          </div>
        </nav>

        <header className="mb-4">
          <h1 className="font-display text-2xl font-bold">
            {vocab.prepSheet} · {drop.title}
          </h1>
          <p className="text-sm text-muted-foreground print:text-foreground">
            {ctx.vendor.name} · {formatIstDate(fStart)}, {formatIstTime(fStart)} – {formatIstTime(fEnd)} ·{" "}
            {packing.length} orders · printed {formatIstDate(new Date())} {formatIstTime(new Date())}
          </p>
        </header>

        {stillOpen && (
          <div
            role="note"
            className="mb-4 flex gap-2 rounded-md border border-amber-500/60 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-100 print:border-foreground print:bg-transparent print:text-foreground"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <p>
              <span className="font-semibold">Orders can still change</span> until {formatIstDate(new Date(drop.closesAt))},{" "}
              {formatIstTime(new Date(drop.closesAt))}.{" "}
              <Link
                href={`/drops/${drop.id}/edit`}
                className="inline-flex min-h-11 items-center font-semibold underline print:hidden"
              >
                Close orders now
              </Link>
            </p>
          </div>
        )}

        <section aria-labelledby="cook-h" className="mb-6 break-inside-avoid">
          <h2 id="cook-h" className="border-b pb-1 text-lg font-bold">
            1. {food ? "Cook list" : "Item totals"}
          </h2>
          {cook.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">
              {food ? "No orders to cook yet." : "No orders yet."}
            </p>
          ) : (
            <TotalsTable
              showCapacity
              rows={cook.map((p) => ({
                key: p.dropItemId,
                name: p.name,
                emoji: p.emoji,
                qty: p.qtyOrdered,
                free: p.qtyFree,
                sizes: p.sizes,
                capacity: p.maxQty === null ? "—" : `${p.qtyOrdered}/${p.maxQty}`,
              }))}
            />
          )}
        </section>

        <section aria-labelledby="who-h" className="mb-6 print:break-before-page">
          <h2 id="who-h" className="border-b pb-1 text-lg font-bold">
            2. Who gets what
          </h2>
          {byItem.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">No orders yet.</p>
          ) : (
            <WhoGetsWhat rows={byItem} />
          )}
        </section>

        <section aria-labelledby="pack-h" className="mb-6 print:break-before-page">
          <h2 id="pack-h" className="border-b pb-1 text-lg font-bold">
            3. {food ? "Packing list" : "Order by order"}
          </h2>
          {packing.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">No orders to pack.</p>
          ) : (
            <PackingSlips orders={packing} />
          )}
        </section>

        <section aria-labelledby="handover-h" className="print:break-before-page">
          <h2 id="handover-h" className="border-b pb-1 text-lg font-bold">
            4. Delivery / pickup list
          </h2>
          {(drop.fulfilmentMode !== "PICKUP" || delivery.length > 0) && (
            <HandoverTable title="Delivery" orders={delivery} showAddress vendorName={ctx.vendor.name} />
          )}
          {(drop.fulfilmentMode !== "DELIVERY" || pickup.length > 0) && (
            <>
              {drop.pickupNote && (
                <p className="mt-3 text-sm">
                  <span className="font-semibold">Pickup point: </span>
                  {drop.pickupNote}
                </p>
              )}
              <HandoverTable title="Pickup" orders={pickup} showAddress={false} vendorName={ctx.vendor.name} />
            </>
          )}
        </section>
      </div>
    </main>
  );
}
