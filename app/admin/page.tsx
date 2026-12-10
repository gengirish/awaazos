import { notFound } from "next/navigation";
import { Suspense } from "react";

import { FunnelSummary } from "@/components/admin/today/FunnelSummary";
import { HeartbeatSection } from "@/components/admin/today/HeartbeatSection";
import { KpiStrip } from "@/components/admin/today/KpiStrip";
import { NeedsYouCards } from "@/components/admin/today/NeedsYouCards";
import { SalesTodaySection } from "@/components/admin/today/SalesTodaySection";
import { SectionSkeleton } from "@/components/admin/today/SectionSkeleton";
import { TodayAlerts } from "@/components/admin/today/TodayAlerts";
import { TodayHeader } from "@/components/admin/today/TodayHeader";
import { UnpaidOrdersTable } from "@/components/admin/today/UnpaidOrdersTable";
import { istDayStart } from "@/lib/admin-metrics";
import { TODAY_PERIOD_DAYS, parseTodayPeriod, periodRange } from "@/lib/admin-today";
import { startTodayLoads } from "@/lib/admin-today-server";
import { BRAND_NAME } from "@/lib/brand";
import { AuthError, requirePlatformRole } from "@/lib/rbac";

export const dynamic = "force-dynamic";
export const metadata = { title: `Today — ${BRAND_NAME} admin` };

/**
 * /admin "Today": what needs an admin right now. Rules in the header of lib/admin-today.ts. The role
 * check runs before any <Suspense>, so a refused role still gets a real 404 (no loading.tsx here).
 * Each section awaits only its own reads and streams in on its own.
 */
export default async function AdminTodayPage(props: { searchParams: Promise<{ period?: string | string[] }> }) {
  let user: Awaited<ReturnType<typeof requirePlatformRole>>["user"];
  try {
    ({ user } = await requirePlatformRole("SALES"));
  } catch (err) {
    if (err instanceof AuthError) notFound();
    throw err;
  }

  const now = new Date();
  const firstName = user.name?.trim().split(/\s+/)[0] ?? null;

  if (user.role === "SALES") {
    return (
      <>
        <TodayHeader now={now} firstName={firstName} period={null} />
        <main id="main" className="mx-auto max-w-6xl space-y-6">
          <Suspense fallback={<SectionSkeleton title="Your demo stores" variant="cards" count={4} />}>
            <SalesTodaySection userId={user.id} now={now} />
          </Suspense>
        </main>
      </>
    );
  }

  const period = parseTodayPeriod((await props.searchParams).period);
  const days = TODAY_PERIOD_DAYS[period];
  const canManageStores = user.role === "SUPER_ADMIN";
  const loads = startTodayLoads(now, { period, withContacts: canManageStores });

  return (
    <>
      <TodayHeader
        now={now}
        firstName={firstName}
        period={{ value: period, range: periodRange(istDayStart(days, now), istDayStart(0, now)) }}
        showSearch={user.role === "SUPER_ADMIN"}
      />
      <main id="main" className="mx-auto max-w-6xl space-y-6">
        <Suspense fallback={null}>
          <TodayAlerts metrics={loads.metrics} />
        </Suspense>
        <Suspense fallback={<SectionSkeleton title="Needs you today" variant="cards" count={canManageStores ? 4 : 3} />}>
          <NeedsYouCards
            funnel={loads.funnel}
            heartbeat={loads.heartbeat}
            now={now}
            days={days}
            canManageStores={canManageStores}
          />
        </Suspense>
        <Suspense fallback={<SectionSkeleton title="Key numbers" variant="strip" count={5} />}>
          <KpiStrip metrics={loads.metrics} days={days} />
        </Suspense>
        <div className="grid items-start gap-6 lg:grid-cols-2">
          <Suspense fallback={<SectionSkeleton title="Where buyers drop off" variant="rows" count={4} />}>
            <FunnelSummary funnel={loads.funnel} metrics={loads.metrics} />
          </Suspense>
          <Suspense fallback={<SectionSkeleton title="Seller heartbeat" variant="rows" count={5} />}>
            <HeartbeatSection
              heartbeat={loads.heartbeat}
              canNudge={canManageStores}
              senderName={user.name?.trim() || null}
            />
          </Suspense>
        </div>
        <Suspense fallback={<SectionSkeleton title="Unpaid orders" variant="rows" count={3} />}>
          <UnpaidOrdersTable funnel={loads.funnel} />
        </Suspense>
      </main>
    </>
  );
}
