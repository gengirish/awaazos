import { Download } from "lucide-react";

import { AnalyticsTabs } from "@/components/profit/AnalyticsTabs";
import { BestEarnersList } from "@/components/profit/BestEarnersList";
import { CostMethodControl } from "@/components/profit/CostMethodControl";
import { DropProfitList } from "@/components/profit/DropProfitList";
import { ExpensePanel } from "@/components/profit/ExpensePanel";
import { ProfitPeriodPicker } from "@/components/profit/ProfitPeriodPicker";
import { ProfitSummaryCard } from "@/components/profit/ProfitSummaryCard";
import { StockTable } from "@/components/profit/StockTable";
import { loadDropProfits } from "@/lib/drop-profit-server";
import { categoriesForEntry, expenseCategoryLabel } from "@/lib/expense";
import { prisma } from "@/lib/prisma";
import type { ProfitPeriod } from "@/lib/profit";
import { loadProfitPage } from "@/lib/profit-server";
import type { StoreKind } from "@/lib/store-vocabulary";

/** The Profit tab: a server component; client JS only inside ExpensePanel and CostMethodControl. */
export async function ProfitTab(props: {
  vendorId: string;
  vendorName: string;
  kind: StoreKind;
  period: ProfitPeriod;
  todayKey: string;
  isOwner: boolean;
}) {
  const { vendorId, kind, period } = props;
  const data = await loadProfitPage(prisma, vendorId, kind, period);
  const dropRows = await loadDropProfits(
    prisma,
    vendorId,
    { fromDay: period.fromDay, toDay: period.toDay },
    data.costMethod,
  );
  const categories = categoriesForEntry(data.costMethod).map((key) => ({
    key,
    label: expenseCategoryLabel(key, kind),
  }));

  return (
    <div className="bg-background p-4 pb-10 md:p-6">
      <header className="mx-auto mb-4 max-w-6xl">
        <h1 className="font-display text-2xl font-bold text-foreground">Analytics</h1>
        <p className="text-sm text-muted-foreground">What {props.vendorName} kept</p>
      </header>
      <main id="main" className="mx-auto max-w-6xl">
        <AnalyticsTabs active="profit" />
        <ProfitPeriodPicker periodKey={period.key} todayKey={props.todayKey} />
        <div className="grid min-w-0 gap-6">
          <ProfitSummaryCard summary={data.summary} kind={kind} periodLabel={period.label} />
          <CostMethodControl
            setting={data.costMethodSetting}
            resolved={data.costMethod}
            kind={kind}
            canEdit={props.isOwner}
          />
          <ExpensePanel expenses={data.expenses} categories={categories} todayKey={props.todayKey} kind={kind} />
          {dropRows.length > 0 ? <DropProfitList rows={dropRows} /> : null}
          {data.costMethod === "ITEM_COST" ? <BestEarnersList rows={data.bestEarners} /> : null}
          {data.stockTable ? <StockTable rows={data.stockTable} /> : null}
          <p>
            <a
              href={`/api/profit/export?period=${period.key}`}
              className="inline-flex min-h-11 items-center gap-2 rounded-md border border-input bg-background px-4 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Download CSV
            </a>
          </p>
        </div>
      </main>
    </div>
  );
}
