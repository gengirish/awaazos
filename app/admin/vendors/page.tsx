import Link from "next/link";
import { notFound } from "next/navigation";

import { AdminNav } from "@/components/admin/AdminNav";
import { AskSupportAccessButton } from "@/components/admin/AskSupportAccessButton";
import { FreeAccessForm } from "@/components/admin/FreeAccessForm";
import { StoreContactCard } from "@/components/admin/StoreContactCard";
import { StoreHealthLine } from "@/components/admin/StoreHealthLine";
import { StorePriceForm } from "@/components/admin/StorePriceForm";
import { StoreSurveySummary } from "@/components/admin/StoreSurveySummary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { freeAccessMaxYmd, istTodayYmd } from "@/lib/admin-free-access";
import { healthFor, loadStoreHealth } from "@/lib/admin-store-health";
import { ADMIN_VENDOR_LIST_LIMIT, listAdminVendors, type AdminVendorRow } from "@/lib/admin-vendors";
import { PLAN_LIMITS } from "@/lib/constants";
import { formatIstDate } from "@/lib/datetime";
import { utcToIstParts } from "@/lib/drops-time";
import { loadSurveyAnswersFor } from "@/lib/owner-survey-server";
import { billingAccess, trialDaysLeft } from "@/lib/plan";
import { AuthError, requirePlatformRole } from "@/lib/rbac";
import { storeContact } from "@/lib/store-contact";
import { LIVE_SUBSCRIPTION_STATUSES } from "@/lib/subscription";
import { storesWithLiveGrant } from "@/lib/support-access-server";
import { supportViewHref } from "@/lib/support-view";
import { BRAND_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";
export const metadata = { title: `Admin stores — ${BRAND_NAME}` };

/** Where the store stands today, and what a free-until date would change. */
function describeBilling(vendor: AdminVendorRow, now: Date): { status: string; note: string | null } {
  const access = billingAccess(vendor, now);
  switch (access.kind) {
    case "paid":
      return {
        status: vendor.planExpiresAt
          ? `${PLAN_LIMITS[access.plan].label}, paid until ${formatIstDate(vendor.planExpiresAt)}`
          : `${PLAN_LIMITS[access.plan].label}, paid`,
        note: "This store is paying. A free-until date only applies if their plan runs out before it.",
      };
    case "trial": {
      const days = trialDaysLeft(access.endsAt, now);
      return {
        status: `Free until ${formatIstDate(access.endsAt)} (${days} ${days === 1 ? "day" : "days"} left)`,
        note: null,
      };
    }
    case "locked":
      return { status: `Locked since ${formatIstDate(access.since)}`, note: null };
    case "free":
      return {
        status: "Old free tier, no end date",
        note: "This store never locks today. With a date it gets Starter features until then, and locks afterwards unless they subscribe.",
      };
  }
}

export default async function AdminVendorsPage(props: { searchParams: Promise<{ q?: string | string[] }> }) {
  // Same rule as /admin/metrics: role read from the database, and 404 rather
  // than 403 so the page does not disclose that it exists.
  let admin: Awaited<ReturnType<typeof requirePlatformRole>>["user"];
  try {
    ({ user: admin } = await requirePlatformRole("SUPER_ADMIN"));
  } catch (err) {
    if (err instanceof AuthError) notFound();
    throw err;
  }

  const { q: rawQ } = await props.searchParams;
  const q = (Array.isArray(rawQ) ? rawQ[0] : rawQ)?.trim().slice(0, 100) ?? "";

  const now = new Date();
  const vendors = await listAdminVendors(q);
  const vendorIds = vendors.map((v) => v.id);
  const [health, surveys, supportOpen] = await Promise.all([
    loadStoreHealth(vendorIds, now),
    loadSurveyAnswersFor(vendorIds),
    storesWithLiveGrant(vendorIds, now),
  ]);
  const todayYmd = istTodayYmd(now);
  const maxYmd = freeAccessMaxYmd(now);

  return (
    <div className="min-h-screen bg-background p-4 pb-10 md:p-6">
      <a href="#stores" className="sr-only focus:not-sr-only">
        Skip to stores
      </a>
      <header className="mx-auto mb-6 max-w-3xl">
        <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Internal · Platform admin</p>
        <h1 className="mt-1 font-display text-3xl font-bold text-foreground">Stores</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Let a store use {BRAND_NAME} free until a date you pick, set its own price using what its owner told us in
          the survey, or ask its owner for feedback.
        </p>
        <AdminNav current="/admin/vendors" superAdmin />
      </header>

      <main id="main" className="mx-auto max-w-3xl">
        <form method="get" role="search" className="mb-6 flex flex-wrap items-end gap-3">
          <div className="min-w-0 flex-1">
            <Label htmlFor="store-search">Search by store name, link or owner email</Label>
            <Input id="store-search" name="q" type="search" defaultValue={q} className="mt-1" />
          </div>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>

        <section id="stores" aria-labelledby="stores-heading">
          <h2 id="stores-heading" className="sr-only">
            Stores
          </h2>
          {vendors.length === 0 ? (
            <EmptyState
              role={q ? "status" : undefined}
              title={q ? "No store matches that search" : "No stores yet"}
              description={q ? "Try part of the store name, its link or the owner's email." : "Stores appear here once someone signs up."}
            />
          ) : (
            <ul className="space-y-4">
              {vendors.map((vendor) => {
                const { status, note } = describeBilling(vendor, now);
                const currentYmd =
                  vendor.trialEndsAt && vendor.trialEndsAt.getTime() > now.getTime()
                    ? utcToIstParts(vendor.trialEndsAt).ymd
                    : null;
                return (
                  <li key={vendor.id} className="rounded-lg border bg-card p-4 shadow-xs sm:p-5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="truncate font-semibold text-foreground">{vendor.name}</h3>
                        <p className="truncate font-mono text-xs text-muted-foreground">/s/{vendor.slug}</p>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {vendor.isDemo ? <Badge variant="outline">Demo</Badge> : null}
                        {vendor.isActive ? null : <Badge variant="secondary">Inactive</Badge>}
                      </div>
                    </div>
                    {supportOpen.has(vendor.id) ? (
                      <p className="mt-2 text-sm">
                        <Link href={supportViewHref(vendor.id)} className="font-medium text-primary underline">
                          Support view
                        </Link>
                        <span className="text-muted-foreground"> · the owner has support access on</span>
                      </p>
                    ) : vendor.isDemo || !vendor.isActive ? null : (
                      <div className="mt-2">
                        <AskSupportAccessButton vendorId={vendor.id} vendorName={vendor.name} />
                      </div>
                    )}
                    <p className="mt-2 text-sm text-foreground">{status}</p>
                    <p className="text-xs text-muted-foreground">Signed up {formatIstDate(vendor.createdAt)}</p>
                    {vendor.referredBy ? (
                      <p className="text-xs text-muted-foreground">
                        Referred by <span className="font-mono">{vendor.referredBy.slug}</span>
                      </p>
                    ) : null}
                    <StoreHealthLine health={healthFor(health, vendor.id)} now={now} />
                    {note ? <p className="mt-2 text-sm text-muted-foreground">{note}</p> : null}
                    <StoreSurveySummary answers={surveys.get(vendor.id) ?? null} />
                    {/* A demo store's owner is our internal account; its seller is on /admin/demo-stores. */}
                    {vendor.isDemo ? null : (
                      <StoreContactCard
                        storeName={vendor.name}
                        senderName={admin.name}
                        contact={storeContact({
                          phone: vendor.phone,
                          email: vendor.email,
                          whatsappNumber: vendor.settings?.whatsappNumber ?? null,
                          owners: vendor.staff.map((s) => ({ name: s.user.name ?? s.name, email: s.user.email })),
                        })}
                      />
                    )}
                    <div className="mt-4">
                      <FreeAccessForm
                        vendorId={vendor.id}
                        vendorName={vendor.name}
                        currentYmd={currentYmd}
                        todayYmd={todayYmd}
                        maxYmd={maxYmd}
                      />
                    </div>
                    <div className="mt-4 border-t pt-4">
                      <StorePriceForm
                        vendorId={vendor.id}
                        vendorName={vendor.name}
                        customPricePaise={vendor.customPricePaise}
                        hasLiveSubscription={LIVE_SUBSCRIPTION_STATUSES.includes(
                          vendor.settings?.razorpaySubStatus ?? "",
                        )}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {vendors.length === ADMIN_VENDOR_LIST_LIMIT ? (
            <p className="mt-4 text-sm text-muted-foreground">
              Showing the newest {ADMIN_VENDOR_LIST_LIMIT} stores. Search to find an older one.
            </p>
          ) : null}
        </section>
      </main>
    </div>
  );
}
