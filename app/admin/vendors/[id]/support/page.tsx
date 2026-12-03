import Link from "next/link";
import { notFound } from "next/navigation";
import { OrderSource, PaymentMethod, PaymentStatus } from "@prisma/client";

import { AdminNav } from "@/components/admin/AdminNav";
import { AskSupportAccessButton } from "@/components/admin/AskSupportAccessButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { BRAND_NAME } from "@/lib/brand";
import { paymentMethodLabel } from "@/lib/cash-tender";
import { formatINR } from "@/lib/currency";
import { formatIstDateTime } from "@/lib/datetime";
import { AuthError, requirePlatformRole } from "@/lib/rbac";
import { storeVocabulary } from "@/lib/store-vocabulary";
import { liveSupportGrant, logSupportView } from "@/lib/support-access-server";
import {
  PAYMENT_STATUS_LABEL,
  paymentClaimWaiting,
  SUPPORT_ORDERS_PAGE_SIZE,
  SUPPORT_TABS,
  supportOrderEvents,
  supportOrderKind,
  supportTab,
  supportTabLabel,
  supportViewHref,
  type SupportTab,
} from "@/lib/support-view";
import {
  listSupportOrders,
  loadSupportOrder,
  loadSupportStore,
  type SupportOrderDetail,
  type SupportOrderRow,
} from "@/lib/support-view-server";
import { parseTransactionListQuery, searchParamsToURLSearchParams } from "@/lib/transaction-list-params";

import { DropsTab } from "./drops-tab";
import { MenuTab } from "./menu-tab";
import { SettingsTab } from "./settings-tab";

export const dynamic = "force-dynamic";
export const metadata = { title: `Support view — ${BRAND_NAME}`, robots: { index: false } };

type SearchParams = Record<string, string | string[] | undefined>;

const SELECT_CLASS =
  "mt-1 flex min-h-11 w-full rounded-md border border-input bg-background px-3 text-base ring-offset-background focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";
const TH = "px-3 py-2 text-left font-medium text-muted-foreground";
const TH_NUM = "px-3 py-2 text-right font-medium text-muted-foreground";

const SOURCE_OPTIONS: { value: OrderSource; label: string }[] = [
  { value: "STOREFRONT", label: "Online orders" },
  { value: "VOICE", label: "Counter, by voice" },
  { value: "MANUAL", label: "Counter, by tap" },
];

function first(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
}

/**
 * /admin/vendors/[id]/support — the read-only support view (docs/SUPPORT_VIEW_PLAN.md
 * steps 2 and 3; rules in lib/support-view.ts). SUPER_ADMIN only, and only while
 * the store's owner has support access on. Each load logs the screen before it
 * reads any store data. Tabs (`?tab=`): Orders with one bill (`?bill=`), Menu,
 * Pre-orders, Settings. With access off: "Ask the owner", which only emails.
 */
export default async function SupportViewPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  let admin: Awaited<ReturnType<typeof requirePlatformRole>>["user"];
  try {
    ({ user: admin } = await requirePlatformRole("SUPER_ADMIN"));
  } catch (err) {
    if (err instanceof AuthError) notFound();
    throw err;
  }

  const { id } = await props.params;
  const store = await loadSupportStore(id);
  if (!store) notFound();

  const raw = await props.searchParams;
  const bill = first(raw.bill).slice(0, 40);
  const tab = supportTab(first(raw.tab), bill);
  const vocab = storeVocabulary(store.stallType);
  const grant = await liveSupportGrant(store.id);

  return (
    <div className="min-h-screen bg-background p-4 pb-10 md:p-6">
      <a href="#main" className="sr-only focus:not-sr-only">
        Skip to support view
      </a>
      <header className="mx-auto mb-6 max-w-5xl">
        <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
          Internal · Support view · read only
        </p>
        <h1 className="mt-1 font-display text-3xl font-bold text-foreground">{store.name}</h1>
        <p className="mt-1 font-mono text-xs text-muted-foreground">/s/{store.slug}</p>
        <p className="mt-2 text-sm">
          <Link href={`/admin/vendors?q=${encodeURIComponent(store.slug)}`} className="text-primary underline">
            Back to this store on Stores
          </Link>
        </p>
        <AdminNav current="/admin/vendors" superAdmin />
      </header>

      <main id="main" className="mx-auto max-w-5xl">
        {grant ? (
          <>
            <p role="status" className="mb-4 text-sm text-muted-foreground">
              The owner has support access on until {formatIstDateTime(grant.endsAt)} IST. You can look, not change
              anything. Buyers&apos; names, phone numbers and addresses stay hidden. The owner sees each visit.
            </p>
            <TabNav vendorId={store.id} current={tab} vocab={vocab} />
            {tab === "menu" ? (
              <MenuTab vendorId={store.id} grantId={grant.id} adminUserId={admin.id} vocab={vocab} />
            ) : tab === "drops" ? (
              <DropsTab vendorId={store.id} grantId={grant.id} adminUserId={admin.id} />
            ) : tab === "settings" ? (
              <SettingsTab store={store} grantId={grant.id} adminUserId={admin.id} vocab={vocab} />
            ) : bill ? (
              <OneBill vendorId={store.id} bill={bill} grantId={grant.id} adminUserId={admin.id} />
            ) : (
              <OrdersTab vendorId={store.id} raw={raw} grantId={grant.id} adminUserId={admin.id} />
            )}
          </>
        ) : (
          <Notice tone="warning">
            <h2 className="font-semibold">Support access is off for this store</h2>
            <p className="mt-1">
              Ask the owner to turn it on in Settings → Help from support. Nothing of this store is shown until they do.
            </p>
            {store.isDemo || !store.isActive ? null : (
              <div className="mt-3">
                <AskSupportAccessButton vendorId={store.id} vendorName={store.name} />
              </div>
            )}
          </Notice>
        )}
      </main>
    </div>
  );
}

function TabNav({
  vendorId,
  current,
  vocab,
}: {
  vendorId: string;
  current: SupportTab;
  vocab: { catalogueTitle: string };
}) {
  return (
    <nav aria-label="Support view sections" className="mb-5 flex flex-wrap gap-1 border-b">
      {SUPPORT_TABS.map((t) => {
        const active = t === current;
        return (
          <Link
            key={t}
            href={supportViewHref(vendorId, t === "orders" ? {} : { tab: t })}
            aria-current={active ? "page" : undefined}
            className={`inline-flex min-h-11 items-center border-b-2 px-3 text-sm font-medium ${
              active
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {supportTabLabel(t, vocab)}
          </Link>
        );
      })}
    </nav>
  );
}

async function OrdersTab({
  vendorId,
  raw,
  grantId,
  adminUserId,
}: {
  vendorId: string;
  raw: SearchParams;
  grantId: string;
  adminUserId: string;
}) {
  await logSupportView({ id: grantId }, vendorId, adminUserId, "orders");

  const sp = searchParamsToURLSearchParams(raw);
  sp.delete("bill");
  const parsed = parseTransactionListQuery(sp);
  const badFilter = "error" in parsed;
  const query = badFilter ? { page: 1, limit: SUPPORT_ORDERS_PAGE_SIZE } : { ...parsed, limit: SUPPORT_ORDERS_PAGE_SIZE };
  const { rows, total } = await listSupportOrders(vendorId, query);

  const filters = {
    from: first(raw.from),
    to: first(raw.to),
    source: first(raw.source),
    paymentStatus: first(raw.paymentStatus),
    paymentMethod: first(raw.paymentMethod),
  };
  const pages = Math.max(1, Math.ceil(total / SUPPORT_ORDERS_PAGE_SIZE));
  const page = Math.min(query.page, pages);

  return (
    <section aria-labelledby="orders-heading">
      <h2 id="orders-heading" className="font-display text-xl font-semibold text-foreground">
        Orders
      </h2>

      <form method="get" className="mt-3 grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-3 lg:grid-cols-6">
        <div>
          <Label htmlFor="sv-from">From</Label>
          <Input id="sv-from" name="from" type="date" defaultValue={filters.from} className="mt-1" />
        </div>
        <div>
          <Label htmlFor="sv-to">To</Label>
          <Input id="sv-to" name="to" type="date" defaultValue={filters.to} className="mt-1" />
        </div>
        <div>
          <Label htmlFor="sv-source">Where</Label>
          <select id="sv-source" name="source" defaultValue={filters.source} className={SELECT_CLASS}>
            <option value="">All</option>
            {SOURCE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="sv-status">Payment</Label>
          <select id="sv-status" name="paymentStatus" defaultValue={filters.paymentStatus} className={SELECT_CLASS}>
            <option value="">All</option>
            {Object.values(PaymentStatus).map((s) => (
              <option key={s} value={s}>
                {PAYMENT_STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="sv-method">Method</Label>
          <select id="sv-method" name="paymentMethod" defaultValue={filters.paymentMethod} className={SELECT_CLASS}>
            <option value="">All</option>
            {Object.values(PaymentMethod).map((m) => (
              <option key={m} value={m}>
                {paymentMethodLabel(m)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-end gap-2">
          <Button type="submit">Filter</Button>
          <Button asChild variant="outline">
            <Link href={supportViewHref(vendorId)}>Clear</Link>
          </Button>
        </div>
      </form>

      {badFilter ? (
        <Notice tone="warning" className="mt-3">
          A filter in the link wasn&apos;t understood, so all orders are shown.
        </Notice>
      ) : null}

      <p className="mt-4 text-sm text-muted-foreground" aria-live="polite">
        {total === 0 ? "No orders match." : `${total} ${total === 1 ? "order" : "orders"}, newest first.`}
      </p>

      {rows.length === 0 ? (
        <EmptyState className="mt-3" title="No orders here" description="Try a wider date range or clear the filters." />
      ) : (
        <div className="mt-3 overflow-x-auto rounded-lg border bg-card">
          <table className="w-full min-w-[56rem] text-sm">
            <caption className="sr-only">Orders, newest first. Open a bill number to see its lines.</caption>
            <thead className="border-b">
              <tr>
                <th scope="col" className={TH}>
                  Bill
                </th>
                <th scope="col" className={TH}>
                  When (IST)
                </th>
                <th scope="col" className={TH}>
                  Kind
                </th>
                <th scope="col" className={TH}>
                  Payment
                </th>
                <th scope="col" className={TH}>
                  Status
                </th>
                <th scope="col" className={TH_NUM}>
                  Total
                </th>
                <th scope="col" className={TH}>
                  Buyer phone
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <OrderRow key={row.id} vendorId={vendorId} row={row} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 ? (
        <nav aria-label="Pages" className="mt-4 flex items-center gap-3 text-sm">
          {page > 1 ? (
            <Button asChild variant="outline">
              <Link href={supportViewHref(vendorId, { ...filters, page: page - 1 })}>Newer</Link>
            </Button>
          ) : null}
          <span>
            Page {page} of {pages}
          </span>
          {page < pages ? (
            <Button asChild variant="outline">
              <Link href={supportViewHref(vendorId, { ...filters, page: page + 1 })}>Older</Link>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </section>
  );
}

function OrderRow({ vendorId, row }: { vendorId: string; row: SupportOrderRow }) {
  return (
    <tr className="border-b last:border-0 align-top">
      <td className="px-3 py-2">
        <Link href={supportViewHref(vendorId, { bill: row.billNumber })} className="font-mono text-primary underline">
          {row.billNumber}
        </Link>
        {row.isSample ? (
          <Badge variant="secondary" className="ml-2">
            Sample
          </Badge>
        ) : null}
      </td>
      <td className="px-3 py-2 whitespace-nowrap">{formatIstDateTime(row.createdAt)}</td>
      <td className="px-3 py-2">
        {supportOrderKind(row)}
        {row.drop ? <span className="block text-xs text-muted-foreground">{row.drop.title}</span> : null}
      </td>
      <td className="px-3 py-2">
        {PAYMENT_STATUS_LABEL[row.paymentStatus]} · {paymentMethodLabel(row.paymentMethod)}
        {paymentClaimWaiting(row) ? (
          <span className="block text-xs font-medium text-warning">Buyer says paid, not checked yet</span>
        ) : null}
      </td>
      <td className="px-3 py-2">
        <StatusText row={row} />
      </td>
      <td className="px-3 py-2 text-right font-mono">{formatINR(row.totalPaise)}</td>
      <td className="px-3 py-2 font-mono">{row.phoneLast4 ? `…${row.phoneLast4}` : "—"}</td>
    </tr>
  );
}

function StatusText({ row }: { row: SupportOrderRow }) {
  if (row.source !== "STOREFRONT") return <span>Counter</span>;
  const last = supportOrderEvents(row).at(-1);
  return <span>{last ? last.label : "Placed"}</span>;
}

async function OneBill({
  vendorId,
  bill,
  grantId,
  adminUserId,
}: {
  vendorId: string;
  bill: string;
  grantId: string;
  adminUserId: string;
}) {
  await logSupportView({ id: grantId }, vendorId, adminUserId, "order");
  const order = await loadSupportOrder(vendorId, bill);

  return (
    <section aria-labelledby="bill-heading">
      <p className="mb-3 text-sm">
        <Link href={supportViewHref(vendorId)} className="text-primary underline">
          All orders
        </Link>
      </p>
      <h2 id="bill-heading" className="font-mono text-xl font-semibold text-foreground">
        {bill}
      </h2>
      {order ? (
        <BillDetail order={order} />
      ) : (
        <EmptyState className="mt-3" title="No bill with that number in this store" />
      )}
    </section>
  );
}

function BillDetail({ order }: { order: SupportOrderDetail }) {
  const events = supportOrderEvents(order);
  const rows: [string, string][] = [
    ["Kind", order.drop ? `${supportOrderKind(order)}: ${order.drop.title}` : supportOrderKind(order)],
    ["Payment", `${PAYMENT_STATUS_LABEL[order.paymentStatus]} · ${paymentMethodLabel(order.paymentMethod)}`],
    ["Buyer phone", order.phoneLast4 ? `…${order.phoneLast4}` : "—"],
  ];
  if (order.fulfilmentType) rows.push(["Handover", order.fulfilmentType === "DELIVERY" ? "Delivery" : "Pickup"]);
  if (order.fulfilAt)
    rows.push(["For", `${formatIstDateTime(order.fulfilAt)}${order.fulfilUntil ? ` to ${formatIstDateTime(order.fulfilUntil)}` : ""}`]);
  if (order.orderChannel) rows.push(["Came from", order.orderChannel]);
  if (order.cashReceivedPaise !== null) rows.push(["Cash handed over", formatINR(order.cashReceivedPaise)]);
  if (order.changeGivenPaise !== null) rows.push(["Change given", formatINR(order.changeGivenPaise)]);
  if (order.advancePaidPaise > 0) rows.push(["Advance paid", formatINR(order.advancePaidPaise)]);

  return (
    <div className="mt-3 grid gap-4 lg:grid-cols-2">
      <div className="rounded-lg border bg-card p-4">
        <h3 className="font-semibold text-foreground">Order</h3>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        {paymentClaimWaiting(order) ? (
          <p className="mt-3 text-sm font-medium text-warning">
            The buyer says they paid; the seller hasn&apos;t answered yet.
          </p>
        ) : null}
        <h3 className="mt-4 font-semibold text-foreground">What happened</h3>
        <ol className="mt-2 space-y-1 text-sm">
          {events.map((e) => (
            <li key={e.label}>
              <span className="font-mono text-xs text-muted-foreground">{formatIstDateTime(e.at)}</span> {e.label}
            </li>
          ))}
        </ol>
      </div>

      <div className="rounded-lg border bg-card p-4">
        <h3 className="font-semibold text-foreground">Lines</h3>
        <table className="mt-2 w-full text-sm">
          <caption className="sr-only">Items on this bill</caption>
          <thead className="border-b">
            <tr>
              <th scope="col" className="py-1 pr-2 text-left font-medium text-muted-foreground">
                Item
              </th>
              <th scope="col" className="py-1 pr-2 text-right font-medium text-muted-foreground">
                Qty
              </th>
              <th scope="col" className="py-1 pr-2 text-right font-medium text-muted-foreground">
                Each
              </th>
              <th scope="col" className="py-1 text-right font-medium text-muted-foreground">
                Line
              </th>
            </tr>
          </thead>
          <tbody>
            {order.orderItems.map((l) => (
              <tr key={l.id} className="border-b last:border-0">
                <td className="py-1 pr-2">
                  {l.name}
                  {l.isGift ? <span className="block text-xs text-muted-foreground">Free gift</span> : null}
                  {l.discountPaise > 0 ? (
                    <span className="block text-xs text-muted-foreground">Discount {formatINR(l.discountPaise)}</span>
                  ) : null}
                </td>
                <td className="py-1 pr-2 text-right font-mono">{l.qty}</td>
                <td className="py-1 pr-2 text-right font-mono">{formatINR(l.priceInPaise)}</td>
                <td className="py-1 text-right font-mono">{formatINR(l.totalPaise)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Subtotal</dt>
          <dd className="text-right font-mono">{formatINR(order.subtotalPaise)}</dd>
          {order.discountPaise > 0 ? (
            <>
              <dt className="text-muted-foreground">Discount{order.offerName ? ` (${order.offerName})` : ""}</dt>
              <dd className="text-right font-mono">−{formatINR(order.discountPaise)}</dd>
            </>
          ) : null}
          {order.deliveryFeePaise > 0 ? (
            <>
              <dt className="text-muted-foreground">Delivery</dt>
              <dd className="text-right font-mono">{formatINR(order.deliveryFeePaise)}</dd>
            </>
          ) : null}
          {order.taxPaise > 0 ? (
            <>
              <dt className="text-muted-foreground">Tax</dt>
              <dd className="text-right font-mono">{formatINR(order.taxPaise)}</dd>
            </>
          ) : null}
          <dt className="font-semibold">Total</dt>
          <dd className="text-right font-mono font-semibold">{formatINR(order.totalPaise)}</dd>
        </dl>
      </div>
    </div>
  );
}
