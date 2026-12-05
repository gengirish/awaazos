import { Plus } from "lucide-react";
import Link from "next/link";

import { CommandSearch } from "@/components/admin/CommandSearch";
import { Button } from "@/components/ui/button";
import { type TodayPeriod, istGreeting, todayStamp } from "@/lib/admin-today";
import { cn } from "@/lib/utils";

const PERIOD_LINKS: { value: TodayPeriod; label: string; href: string }[] = [
  { value: "7d", label: "Last 7 days", href: "/admin" },
  { value: "30d", label: "Last 30 days", href: "/admin?period=30d" },
];

export function TodayHeader({
  now,
  firstName,
  period,
  showSearch = false,
}: {
  now: Date;
  firstName: string | null;
  period: { value: TodayPeriod; range: string } | null;
  showSearch?: boolean;
}) {
  return (
    <header className="mx-auto mb-6 flex max-w-6xl flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-sm font-bold text-muted-foreground">{todayStamp(now)}</p>
        <h1 className="font-display text-3xl font-bold text-foreground">
          {istGreeting(now)}
          {firstName ? `, ${firstName}` : ""}
        </h1>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {showSearch ? <CommandSearch /> : null}
        {period ? (
          <>
            <nav aria-label="Period" className="inline-flex rounded-lg border bg-card p-0.5">
              {PERIOD_LINKS.map((l) => {
                const active = l.value === period.value;
                return (
                  <Link
                    key={l.value}
                    href={l.href}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "inline-flex min-h-11 items-center rounded-md px-3 text-sm font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                    )}
                  >
                    {l.label}
                  </Link>
                );
              })}
            </nav>
            <p className="text-sm text-muted-foreground tabular-nums">
              <span className="sr-only">Showing </span>
              {period.range}
            </p>
          </>
        ) : null}
        <Button asChild size="lg">
          <Link href="/admin/demo-stores/new">
            <Plus aria-hidden="true" />
            New demo store
          </Link>
        </Button>
      </div>
    </header>
  );
}
