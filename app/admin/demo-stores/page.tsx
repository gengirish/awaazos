import { notFound } from "next/navigation";

import Link from "next/link";

import { PipelineClient } from "@/components/admin/pipeline/PipelineClient";
import { StoreHealthLine } from "@/components/admin/StoreHealthLine";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { DEMO_PIPELINE_LIMIT } from "@/lib/admin-demo-stores";
import { countTiles, filterTile } from "@/lib/demo-pipeline";
import { parsePipelineStatus, type PipelineSearchParams } from "@/lib/demo-pipeline-filter";
import { loadPipelineItems } from "@/lib/demo-pipeline-server";
import { env } from "@/lib/env";
import { painReelLinks } from "@/lib/pain-reels";
import { AuthError, requirePlatformRole } from "@/lib/rbac";
import { demoVendorIdsBuiltBy } from "@/lib/sales-scope";
import { appBaseUrl } from "@/lib/storefront-razorpay";
import { BRAND_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";
export const metadata = { title: `Admin demo stores — ${BRAND_NAME}` };

export default async function AdminDemoStoresPage({ searchParams }: { searchParams: Promise<PipelineSearchParams> }) {
  // Role read from the database, 404 rather than 403. Any platform ADMIN runs
  // outreach here; SUPER_ADMIN additionally sees the store and admin pages. A
  // SALES user sees only the stores they built and can't delete them.
  let superAdmin: boolean;
  let isSales: boolean;
  let userId: string;
  let senderName: string | null;
  try {
    const { user } = await requirePlatformRole("SALES");
    superAdmin = user.role === "SUPER_ADMIN";
    isSales = user.role === "SALES";
    userId = user.id;
    senderName = user.name;
  } catch (err) {
    if (err instanceof AuthError) notFound();
    throw err;
  }

  const now = new Date();
  const status = parsePipelineStatus(await searchParams);
  const all = await loadPipelineItems(isSales ? await demoVendorIdsBuiltBy(`admin:${userId}`) : undefined, now);
  // Status is derived from dates on read (no stored column), and the tiles need
  // every store's total, so the filter runs here on the one read: only the
  // matching stores reach the browser.
  const counts = countTiles(
    all.map((i) => i.facts),
    now,
  );
  const items = status ? all.filter((i) => filterTile(i.facts, now) === status) : all;

  return (
    <>
      <Toaster richColors position="top-center" />
      <header className="mx-auto mb-6 max-w-3xl">
        <h1 className="font-display text-3xl font-bold text-foreground">Demo-store pipeline</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {isSales ? "Every store you built" : "Every store built"} for a prospect, and what to do next to get it claimed.
        </p>
        <Button asChild className="mt-4">
          <Link href="/admin/demo-stores/new">Build a demo store</Link>
        </Button>
      </header>

      <main id="main" className="mx-auto max-w-3xl">
        <PipelineClient
          items={items}
          counts={counts}
          status={status}
          now={now}
          canDelete={!isSales}
          isSales={isSales}
          sender={{ senderName, senderIsFounder: superAdmin, reels: painReelLinks(env.PAIN_REEL_BASE_URL, appBaseUrl()) }}
          healthLines={Object.fromEntries(items.map((i) => [i.id, <StoreHealthLine key={i.id} health={i.health} now={now} />]))}
        />
        {all.length === DEMO_PIPELINE_LIMIT ? (
          <p className="mt-4 text-sm text-muted-foreground">Showing the newest {DEMO_PIPELINE_LIMIT} demo stores.</p>
        ) : null}
      </main>
    </>
  );
}
