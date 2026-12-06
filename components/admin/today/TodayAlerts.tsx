import { TrackingTripwireBanner } from "@/components/admin/TrackingTripwireBanner";
import type { AdminMetrics } from "@/lib/admin-metrics";
import { settle } from "@/lib/admin-today-server";

/** Fired tracking checks, as on /admin/metrics. Nothing while none fired; a failed load is reported by the key numbers. */
export async function TodayAlerts({ metrics }: { metrics: Promise<AdminMetrics> }) {
  const r = await settle("alerts", metrics);
  if (!r.ok) return null;
  const fired = r.value.tripwires.filter((t) => t.status === "fired");
  if (fired.length === 0) return null;
  return (
    <div className="space-y-3">
      {fired.map((t) => (
        <TrackingTripwireBanner
          key={t.id}
          id={t.id}
          title={t.title}
          explanation={t.explanation}
          openHref="/admin/metrics#checks-heading"
        />
      ))}
    </div>
  );
}
