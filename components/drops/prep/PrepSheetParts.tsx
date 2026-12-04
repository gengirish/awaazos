import { AlertTriangle } from "lucide-react";

import { RiderHandoffButton } from "@/components/drops/orders/RiderHandoffButton";
import { formatINR } from "@/lib/currency";
import { recipientSizesText, type DayProductRow } from "@/lib/dispatch-day";
import { handoverDue, type BoardOrder } from "@/lib/drops-board";
import type { PrepSize } from "@/lib/drops-board";

/**
 * The parts both print sheets share: one pre-order's (`/drops/[id]/prep`) and
 * one day's (`/orders/prep`). Server components; the rider button is the only
 * client part.
 */

export function DueCell({ order }: { order: BoardOrder }) {
  const due = handoverDue(order);
  if (due.kind === "paid") return <span className="font-semibold">Paid</span>;
  if (due.kind === "collect_cash") {
    return (
      <span className="font-bold">
        Collect <span className="font-mono tabular-nums">{formatINR(due.amountPaise)}</span> cash
      </span>
    );
  }
  return (
    <span className="font-bold">
      UPI not paid · <span className="font-mono tabular-nums">{formatINR(due.amountPaise)}</span>
    </span>
  );
}

function customerName(o: BoardOrder): string {
  return o.customerName?.trim() || "Customer";
}

function PhoneLink({ phone }: { phone: string }) {
  return (
    // 44 px tall on screen, so a thumb can call from the sheet; plain text height on paper.
    <a
      href={`tel:${phone}`}
      className="inline-flex min-h-11 items-center font-mono underline-offset-4 hover:underline print:min-h-0"
    >
      {phone}
    </a>
  );
}

export type TotalsRow = {
  key: string;
  name: string;
  emoji: string | null;
  qty: number;
  free: number;
  sizes: PrepSize[];
  /** "2/3" against the pre-order's cap, "—" for no cap; absent = no capacity column. */
  capacity?: string;
};

/** Section 1: units per item, split by size, with free gifts noted. */
export function TotalsTable({ rows, showCapacity }: { rows: TotalsRow[]; showCapacity: boolean }) {
  const total = rows.reduce((s, r) => s + r.qty, 0);
  return (
    <table className="mt-2 w-full text-sm">
      <thead>
        <tr className="text-left text-xs text-muted-foreground print:text-foreground">
          <th scope="col" className="py-1 font-medium">
            Item
          </th>
          <th scope="col" className="py-1 text-right font-medium">
            Qty
          </th>
          {showCapacity && (
            <th scope="col" className="py-1 text-right font-medium">
              Capacity
            </th>
          )}
        </tr>
      </thead>
      <tbody className="divide-y">
        {rows.map((r) => (
          <tr key={r.key}>
            <td className="py-2 text-base">
              {r.emoji && <span aria-hidden>{r.emoji} </span>}
              {r.name}
              {r.sizes.length > 0 ? (
                // By size, for packing: "M 3 · L 2".
                <span className="mt-0.5 block text-sm text-muted-foreground print:text-foreground">
                  {r.sizes.map((z) => `${z.label} ${z.qty}`).join(" · ")}
                </span>
              ) : null}
            </td>
            <td className="py-2 text-right font-mono text-xl font-bold tabular-nums">
              {r.qty}
              {r.free > 0 && (
                <span className="block text-sm font-medium text-muted-foreground print:text-foreground">
                  {r.free} free
                </span>
              )}
            </td>
            {showCapacity && (
              <td className="py-2 text-right font-mono tabular-nums text-muted-foreground print:text-foreground">
                {r.capacity ?? "—"}
              </td>
            )}
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr className="border-t-2">
          <th scope="row" className="py-2 text-left font-semibold">
            Total items
          </th>
          <td className="py-2 text-right font-mono text-xl font-bold tabular-nums">{total}</td>
          {showCapacity && <td />}
        </tr>
      </tfoot>
    </table>
  );
}

/** Section 2: each item, then every order it goes to: "who do I send the 10 breads to". */
export function WhoGetsWhat({ rows }: { rows: DayProductRow<BoardOrder>[] }) {
  return (
    <div className="mt-2 space-y-4">
      {rows.map((r) => (
        <div key={r.key} className="break-inside-avoid">
          <h3 className="text-base font-semibold">
            {r.emoji && <span aria-hidden>{r.emoji} </span>}
            {r.name} <span className="font-mono tabular-nums">× {r.qty}</span>
          </h3>
          <ol className="mt-1 divide-y rounded-md border print:rounded-none">
            {r.recipients.map(({ order: o, qty, free, sizes }) => (
              <li key={o.id} className="p-2.5 text-sm">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-mono font-bold tabular-nums">{qty} ×</span>
                  <span className="font-semibold">{customerName(o)}</span>
                  {o.customerPhone && <PhoneLink phone={o.customerPhone} />}
                  {sizes.length > 0 && <span>({recipientSizesText(sizes)})</span>}
                  {free > 0 && <span className="text-muted-foreground print:text-foreground">{free} free</span>}
                </p>
                <p className="mt-0.5 text-muted-foreground print:text-foreground">
                  {o.fulfilmentType === "PICKUP" ? (
                    "Pickup"
                  ) : (
                    <>
                      Delivery
                      {o.deliveryLocality ? <span className="font-semibold"> · {o.deliveryLocality}</span> : null}
                      {o.deliveryAddress ? <span className="block whitespace-pre-wrap">{o.deliveryAddress}</span> : null}
                    </>
                  )}
                </p>
                <p className="font-mono text-xs text-muted-foreground print:text-foreground">{o.billNumber}</p>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </div>
  );
}

/** Section 3: one card per order with tick boxes. `sourceOf` adds a line saying where it came from. */
export function PackingSlips({
  orders,
  sourceOf,
}: {
  orders: BoardOrder[];
  sourceOf?: (o: BoardOrder) => string | null;
}) {
  return (
    <ol className="mt-2 grid gap-3 sm:grid-cols-2 print:grid-cols-2">
      {orders.map((o, i) => {
        const source = sourceOf?.(o) ?? null;
        return (
          <li key={o.id} className="break-inside-avoid rounded-md border p-3 text-sm">
            <p className="flex items-baseline justify-between gap-2">
              <span className="font-semibold">
                <span className="font-mono">{i + 1}.</span> {customerName(o)}
              </span>
              <span className="text-xs font-medium">{o.fulfilmentType === "PICKUP" ? "Pickup" : "Delivery"}</span>
            </p>
            <p className="font-mono text-xs text-muted-foreground print:text-foreground">{o.billNumber}</p>
            {source && <p className="text-xs text-muted-foreground print:text-foreground">{source}</p>}
            <ul className="mt-2 space-y-1">
              {o.items.map((it) => (
                <li key={it.id}>
                  <span aria-hidden className="mr-1 inline-block h-3.5 w-3.5 border border-foreground align-middle" />
                  <span className="font-mono font-bold tabular-nums">{it.qty} ×</span> {it.name}
                </li>
              ))}
            </ul>
            {o.notes && (
              <p className="mt-2 flex gap-1.5 rounded border-2 border-destructive/60 p-2 font-medium print:border-foreground">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                <span>
                  <span className="font-bold">Note: </span>
                  <span className="whitespace-pre-wrap">{o.notes}</span>
                </span>
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** Section 4: the delivery or pickup list, with what is due and "Copy for rider". */
export function HandoverTable({
  title,
  orders,
  showAddress,
  vendorName,
}: {
  title: string;
  orders: BoardOrder[];
  /** Delivery list: show the address and the "Copy for rider" hand-off. */
  showAddress: boolean;
  vendorName: string;
}) {
  return (
    <div className="mt-4 break-inside-avoid">
      <h3 className="text-base font-semibold">
        {title} ({orders.length})
      </h3>
      {orders.length === 0 ? (
        <p className="text-sm text-muted-foreground">None.</p>
      ) : (
        <ol className="mt-2 divide-y rounded-md border print:rounded-none">
          {orders.map((o, i) => (
            <li key={o.id} className="break-inside-avoid p-3 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-semibold">
                  <span className="font-mono">{i + 1}.</span> {customerName(o)}
                  {o.customerPhone && (
                    <>
                      {" · "}
                      <PhoneLink phone={o.customerPhone} />
                    </>
                  )}
                </p>
                <DueCell order={o} />
              </div>
              {showAddress && o.deliveryLocality && <p className="mt-1 font-semibold">{o.deliveryLocality}</p>}
              {showAddress && o.deliveryAddress && (
                <p className="mt-1 whitespace-pre-wrap text-muted-foreground print:text-foreground">{o.deliveryAddress}</p>
              )}
              <p className="mt-1 font-mono text-xs text-muted-foreground print:text-foreground">{o.billNumber}</p>
              {showAddress && o.fulfilmentStatus !== "DELIVERED" && (
                <RiderHandoffButton order={o} vendorName={vendorName} className="mt-2 max-w-xs" />
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
