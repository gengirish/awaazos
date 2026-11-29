import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { ExpensePanel } from "@/components/profit/ExpensePanel";
import { loadDropProfits } from "@/lib/drop-profit-server";
import { formatINR } from "@/lib/currency";
import { categoriesForEntry, expenseCategoryLabel, istDayKey, resolveCostMethod } from "@/lib/expense";
import { toExpenseDto, EXPENSE_SELECT } from "@/lib/expense-server";
import { formatDropDayLabel, formatIstDate } from "@/lib/drops-time";
import { dropOrdersHref } from "@/lib/drops-board";
import { prisma } from "@/lib/prisma";
import { AuthError, requireVendorRole } from "@/lib/rbac";
import { storeKind } from "@/lib/store-vocabulary";
import { BRAND_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";

export const metadata = { title: `Money · ${BRAND_NAME}` };

type Props = { params: Promise<{ id: string }> };

/**
 * One pre-order's money: what came in, what was spent on it, what was kept
 * (lib/profit.ts rule 6), and the expenses linked to it. MANAGER and up, like
 * cost price. `/drops/[id]` itself only redirects to the orders board, so this
 * is its own path.
 */
export default async function DropMoneyPage({ params }: Props) {
  const { id } = await params;
  let ctx: Awaited<ReturnType<typeof requireVendorRole>>;
  try {
    ctx = await requireVendorRole("MANAGER");
  } catch (e) {
    if (e instanceof AuthError) redirect(e.status === 403 ? "/pos" : "/sign-in");
    throw e;
  }
  const vendorId = ctx.vendor.id;
  const kind = storeKind(ctx.vendor.stallType);

  const [drop, settings] = await Promise.all([
    prisma.drop.findFirst({
      where: { id, vendorId },
      select: { id: true, title: true, date: true, status: true },
    }),
    prisma.vendorSettings.findUnique({ where: { vendorId }, select: { costMethod: true } }),
  ]);
  if (!drop) notFound();
  if (drop.status === "DRAFT") redirect(`/drops/${drop.id}/edit`);

  const method = resolveCostMethod(settings?.costMethod, kind);
  const [rows, expenseRows] = await Promise.all([
    loadDropProfits(prisma, vendorId, { dropIds: [drop.id] }, method),
    prisma.expense.findMany({
      where: { vendorId, dropId: drop.id },
      orderBy: [{ spentOn: "desc" }, { createdAt: "desc" }],
      select: EXPENSE_SELECT,
    }),
  ]);
  const row = rows[0];
  const expenses = expenseRows.map(toExpenseDto);
  const categories = categoriesForEntry(method).map((key) => ({ key, label: expenseCategoryLabel(key, kind) }));

  return (
    <div className="bg-background p-4 pb-10 md:p-6">
      <main id="main-money" className="mx-auto max-w-2xl space-y-6">
        <header className="space-y-1">
          <Link
            href="/drops"
            className="-my-2 inline-flex min-h-11 items-center text-sm text-muted-foreground hover:underline"
          >
            Back to pre-orders
          </Link>
          <h1 className="font-display text-2xl font-semibold [overflow-wrap:anywhere]">{drop.title}</h1>
          <p className="text-sm text-muted-foreground">
            {formatDropDayLabel(drop.date)} · {formatIstDate(drop.date)} ·{" "}
            <Link href={dropOrdersHref(drop.id)} className="underline">
              See its orders
            </Link>
          </p>
        </header>

        <section aria-labelledby="money-heading" className="space-y-3">
          <h2 id="money-heading" className="font-display text-lg font-semibold">
            Money
          </h2>
          <dl className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-xl border bg-card p-3">
              <dt className="text-xs text-muted-foreground">Money in</dt>
              <dd className="text-sm font-semibold tabular-nums">{formatINR(row?.moneyInPaise ?? 0)}</dd>
            </div>
            <div className="rounded-xl border bg-card p-3">
              <dt className="text-xs text-muted-foreground">Spent</dt>
              <dd className="text-sm font-semibold tabular-nums">{formatINR(row?.spentPaise ?? 0)}</dd>
            </div>
            <div className="rounded-xl border bg-card p-3">
              <dt className="text-xs text-muted-foreground">Kept</dt>
              <dd className="text-sm font-semibold tabular-nums">
                {formatINR(row?.keptPaise ?? 0)}
                {row?.keptPercent != null ? ` (${row.keptPercent}%)` : ""}
              </dd>
            </div>
          </dl>
          <p className="text-xs text-muted-foreground">
            {method === "ITEM_COST"
              ? "Spent includes the cost price of what was sold, plus what you note below."
              : "Spent is what you note below."}
            {row && row.unitsWithoutCost > 0
              ? ` ${row.unitsWithoutCost} ${row.unitsWithoutCost === 1 ? "item was" : "items were"} sold without a cost, so Spent may be too low.`
              : ""}
          </p>
        </section>

        <ExpensePanel
          expenses={expenses}
          categories={categories}
          todayKey={istDayKey()}
          kind={kind}
          dropId={drop.id}
          defaultCategory={method === "ITEM_COST" ? "packaging" : "stock"}
        />
      </main>
    </div>
  );
}
