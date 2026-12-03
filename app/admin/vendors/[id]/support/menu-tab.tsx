import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { formatINR } from "@/lib/currency";
import { formatIstDate, formatIstDateTime } from "@/lib/datetime";
import { stockLabel } from "@/lib/inventory";
import { variantPricePaise } from "@/lib/item-variants";
import { offerRuleSummary } from "@/lib/offers";
import type { StoreVocabulary } from "@/lib/store-vocabulary";
import { logSupportView } from "@/lib/support-access-server";
import { offerChannelText, offerStatusText } from "@/lib/support-view";
import { loadSupportMenu, type SupportMenuItem } from "@/lib/support-view-server";

const TH = "px-3 py-2 text-left font-medium text-muted-foreground";
const TH_NUM = "px-3 py-2 text-right font-medium text-muted-foreground";

/**
 * The Menu ("Products") tab of the support view: every item with its price,
 * sizes, availability and stock left (derived), every offer, and the newest
 * deleted items. No cost price (lib/support-view.ts rule 1).
 */
export async function MenuTab({
  vendorId,
  grantId,
  adminUserId,
  vocab,
}: {
  vendorId: string;
  grantId: string;
  adminUserId: string;
  vocab: StoreVocabulary;
}) {
  await logSupportView({ id: grantId }, vendorId, adminUserId, "menu");
  const now = new Date();
  const menu = await loadSupportMenu(vendorId, now);
  const notOnSale = menu.items.filter((i) => !i.isAvailable).length;

  return (
    <section aria-labelledby="menu-heading">
      <h2 id="menu-heading" className="font-display text-xl font-semibold text-foreground">
        {vocab.catalogueTitle}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {menu.items.length} {menu.items.length === 1 ? vocab.item : vocab.items}
        {notOnSale ? `, ${notOnSale} switched off` : ""}
        {menu.deletedTotal ? `, ${menu.deletedTotal} deleted` : ""}. In the store page&apos;s order.
      </p>

      {menu.items.length === 0 ? (
        <EmptyState className="mt-3" title={`No ${vocab.items} yet`} />
      ) : (
        <div className="mt-3 overflow-x-auto rounded-lg border bg-card">
          <table className="w-full min-w-[52rem] text-sm">
            <caption className="sr-only">
              {vocab.Items}, with price, sizes, whether each is on sale and stock left
            </caption>
            <thead className="border-b">
              <tr>
                <th scope="col" className={TH}>
                  {vocab.Item}
                </th>
                <th scope="col" className={TH}>
                  Category
                </th>
                <th scope="col" className={TH_NUM}>
                  Price
                </th>
                <th scope="col" className={TH}>
                  On sale
                </th>
                <th scope="col" className={TH}>
                  Stock
                </th>
              </tr>
            </thead>
            <tbody>
              {menu.items.map((item) => (
                <ItemRow key={item.id} item={item} itemLeft={menu.itemLeft} variantLeft={menu.variantLeft} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3 className="mt-6 font-semibold text-foreground">Offers</h3>
      {menu.offers.length === 0 ? (
        <p className="mt-1 text-sm text-muted-foreground">No offers.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {menu.offers.map((o) => {
            const status = offerStatusText(o, now);
            const giftName = o.freeItemId ? (menu.giftNames.get(o.freeItemId) ?? null) : null;
            return (
              <li key={o.id} className="rounded-lg border bg-card p-3 text-sm">
                <p className="font-medium text-foreground">
                  {o.name}{" "}
                  <Badge variant={status === "Live" ? "default" : "secondary"} className="ml-1">
                    {status}
                  </Badge>
                </p>
                <p className="mt-1">{offerRuleSummary(o, giftName)}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {offerChannelText(o)}
                  {o.startsAt ? ` · from ${formatIstDateTime(o.startsAt)}` : ""}
                  {o.endsAt ? ` · until ${formatIstDateTime(o.endsAt)}` : ""}
                </p>
              </li>
            );
          })}
        </ul>
      )}

      {menu.deletedTotal > 0 ? (
        <>
          <h3 className="mt-6 font-semibold text-foreground">Deleted {vocab.items}</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Kept for old bills and pre-orders; not on the store or the counter.
            {menu.deletedTotal > menu.deleted.length ? ` Newest ${menu.deleted.length} of ${menu.deletedTotal}.` : ""}
          </p>
          <ul className="mt-2 space-y-1 text-sm">
            {menu.deleted.map((d) => (
              <li key={d.id}>
                {d.name} <span className="text-muted-foreground">· {d.category}</span>
                {d.archivedAt ? (
                  <span className="text-muted-foreground"> · deleted {formatIstDate(d.archivedAt)}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

function ItemRow({
  item,
  itemLeft,
  variantLeft,
}: {
  item: SupportMenuItem;
  itemLeft: Map<string, number>;
  variantLeft: Map<string, number>;
}) {
  const onSale = !item.isAvailable ? "Switched off" : item.showOnline ? "Yes" : "Counter only";
  const stock = item.stockQty === null ? null : stockLabel(itemLeft.get(item.id) ?? item.stockQty, item.lowStockAt);
  return (
    <tr className="border-b last:border-0 align-top">
      <td className="px-3 py-2">
        <span className="font-medium text-foreground">{item.name}</span>
        {item.tags.length ? (
          <span className="block text-xs text-muted-foreground">Tags: {item.tags.join(", ")}</span>
        ) : null}
        {item.variants.length ? (
          <ul className="mt-1 space-y-0.5 text-xs">
            {item.variants.map((v) => {
              const vStock = v.stockQty === null ? null : stockLabel(variantLeft.get(v.id) ?? v.stockQty, v.lowStockAt);
              return (
                <li key={v.id}>
                  {v.label} · {formatINR(variantPricePaise(item.priceInPaise, v))}
                  {v.isAvailable ? "" : " · switched off"}
                  {vStock ? ` · ${vStock}` : ""}
                </li>
              );
            })}
          </ul>
        ) : null}
      </td>
      <td className="px-3 py-2">{item.category}</td>
      <td className="px-3 py-2 text-right font-mono whitespace-nowrap">
        {formatINR(item.priceInPaise)}
        {item.unit ? <span className="text-xs text-muted-foreground"> / {item.unit}</span> : null}
      </td>
      <td className="px-3 py-2">{onSale}</td>
      <td className="px-3 py-2">
        {item.variants.length ? "By size" : (stock ?? <span className="text-muted-foreground">Not tracked</span>)}
      </td>
    </tr>
  );
}
