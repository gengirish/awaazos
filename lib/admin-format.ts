/** Number formatting shared by /admin/metrics and /admin (Today), so both print a figure the same way. Pure and client-safe. */
import type { MetricChange } from "@/lib/admin-metric-change";

export const ONE_DECIMAL = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Colour class for a change's tone; the label always carries the meaning too. */
export function changeToneClass(change: Pick<MetricChange, "tone">): string {
  if (change.tone === "up") return "text-success";
  if (change.tone === "down") return "text-destructive";
  return "text-muted-foreground";
}

/** "12.5%" from a 0-1 share. */
export function formatVoiceShare(share: number): string {
  return `${ONE_DECIMAL.format(share * 100)}%`;
}
