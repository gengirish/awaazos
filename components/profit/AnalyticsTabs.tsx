import Link from "next/link";

import { cn } from "@/lib/utils";

const TABS = [
  { key: "sales", label: "Sales", href: "/analytics" },
  { key: "profit", label: "Profit", href: "/analytics?tab=profit" },
] as const;

/**
 * Sales | Profit switch. Links, not tabs: each is its own server render, and the
 * current one carries `aria-current="page"` and is filled and bold.
 */
export function AnalyticsTabs({ active }: { active: "sales" | "profit" }) {
  return (
    <nav aria-label="Analytics view" className="mb-4">
      <ul className="m-0 grid max-w-sm list-none grid-cols-2 gap-2 p-0">
        {TABS.map((t) => (
          <li key={t.key}>
            <Link
              href={t.href}
              aria-current={active === t.key ? "page" : undefined}
              className={cn(
                "inline-flex min-h-11 w-full items-center justify-center rounded-full px-4 text-sm transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                active === t.key
                  ? "bg-primary font-semibold text-primary-foreground"
                  : "bg-muted font-medium text-muted-foreground hover:bg-muted/80",
              )}
            >
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
