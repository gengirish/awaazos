import { ChevronDown, Eye } from "lucide-react";

import { formatIstDate } from "@/lib/datetime";
import type { SellerStoreViews } from "@/lib/seller-store-views";
import { cn } from "@/lib/utils";

/**
 * How often the store was opened lately, above the orders board. A server
 * component and a native <details>, so it adds no client JS to /orders. Folded
 * to one 44 px row, so it never pushes the orders down a phone; the breakdown
 * and what the number means are inside.
 */
export function StoreViewsCard({ views, className }: { views: SellerStoreViews; className?: string }) {
  return (
    <details className={cn("group rounded-lg border border-border bg-card text-card-foreground", className)}>
      <summary
        className={cn(
          "flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-sm [&::-webkit-details-marker]:hidden",
          "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
        )}
      >
        <Eye className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="font-medium">{views.headline}</span>
          {views.today ? <span className="text-muted-foreground"> · {views.today}</span> : null}
        </span>
        <ChevronDown
          className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
          aria-hidden="true"
        />
      </summary>
      <div className="space-y-1 px-3 pb-3 pl-9 text-sm">
        {views.sources ? (
          <p>
            <span className="text-muted-foreground">From: </span>
            {views.sources}
          </p>
        ) : (
          <p>Share your store link on Instagram or WhatsApp to bring buyers in.</p>
        )}
        <p className="text-xs text-muted-foreground">
          Each time someone opens your store page counts once, so one person opening it twice counts twice. Your own
          visits while signed in are not counted.
          {views.countedSince ? ` Counting started on ${formatIstDate(views.countedSince)}.` : null}
        </p>
      </div>
    </details>
  );
}
