import { EmptyState } from "@/components/ui/empty-state";
import { formatINR } from "@/lib/currency";
import { formatIstDateTime } from "@/lib/datetime";
import { dropStateLabel } from "@/lib/drop-state";
import { logSupportView } from "@/lib/support-access-server";
import { dropItemSoldText, handoverLabel, SUPPORT_DROPS_SHOWN } from "@/lib/support-view";
import { loadSupportDrops, type SupportDrop } from "@/lib/support-view-server";

const TH = "py-1 pr-2 text-left font-medium text-muted-foreground";
const TH_NUM = "py-1 pr-2 text-right font-medium text-muted-foreground";

/**
 * The Pre-orders tab of the support view: the newest pre-orders by cut-off,
 * each with its state (computed, lib/drop-state.ts), times and items with cap
 * and sold count (derived, lib/drops.ts). No buyer lists.
 */
export async function DropsTab({
  vendorId,
  grantId,
  adminUserId,
}: {
  vendorId: string;
  grantId: string;
  adminUserId: string;
}) {
  await logSupportView({ id: grantId }, vendorId, adminUserId, "drops");
  const now = new Date();
  const { drops, total } = await loadSupportDrops(vendorId, now);

  return (
    <section aria-labelledby="drops-heading">
      <h2 id="drops-heading" className="font-display text-xl font-semibold text-foreground">
        Pre-orders
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {total === 0
          ? "No pre-orders yet."
          : total > SUPPORT_DROPS_SHOWN
            ? `Newest ${drops.length} of ${total}, latest cut-off first.`
            : `${total} ${total === 1 ? "pre-order" : "pre-orders"}, latest cut-off first.`}{" "}
        Sold counts are orders holding stock right now.
      </p>
      {drops.length === 0 ? (
        <EmptyState className="mt-3" title="No pre-orders yet" />
      ) : (
        <ul className="mt-3 space-y-3">
          {drops.map((d) => (
            <DropCard key={d.id} drop={d} now={now} />
          ))}
        </ul>
      )}
    </section>
  );
}

function DropCard({ drop, now }: { drop: SupportDrop; now: Date }) {
  const rows: [string, string][] = [
    ["State", dropStateLabel(drop, now)],
    ["Cut-off", formatIstDateTime(drop.closesAt)],
  ];
  if (drop.opensAt) rows.push(["Opens", formatIstDateTime(drop.opensAt)]);
  rows.push([
    "Handover",
    `${handoverLabel(drop.fulfilmentMode)}, ${formatIstDateTime(drop.fulfilmentStartsAt)} to ${formatIstDateTime(drop.fulfilmentEndsAt)}`,
  ]);
  if (drop.fulfilmentMode !== "PICKUP") rows.push(["Delivery fee", formatINR(drop.deliveryFeePaise)]);
  rows.push(["Everyday menu while open", drop.showEverydayMenu ? "Shown" : "Hidden"]);

  return (
    <li className="rounded-lg border bg-card p-4">
      <h3 className="font-semibold text-foreground">{drop.title}</h3>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {drop.items.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No items.</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[28rem] text-sm">
            <caption className="sr-only">Items in {drop.title}, with price, sold count and limits</caption>
            <thead className="border-b">
              <tr>
                <th scope="col" className={TH}>
                  Item
                </th>
                <th scope="col" className={TH_NUM}>
                  Price
                </th>
                <th scope="col" className={TH}>
                  Sold
                </th>
                <th scope="col" className={TH}>
                  Per order
                </th>
              </tr>
            </thead>
            <tbody>
              {drop.items.map((i) => (
                <tr key={i.id} className="border-b last:border-0">
                  <td className="py-1 pr-2">{i.menuItem.name}</td>
                  <td className="py-1 pr-2 text-right font-mono">{formatINR(i.priceInPaise)}</td>
                  <td className="py-1 pr-2">{dropItemSoldText(drop.sold.get(i.id) ?? 0, i.maxQty)}</td>
                  <td className="py-1 pr-2">{i.perOrderLimit === null ? "No limit" : `Up to ${i.perOrderLimit}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </li>
  );
}
