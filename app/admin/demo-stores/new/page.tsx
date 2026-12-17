import { notFound } from "next/navigation";

import { DemoStoreForm } from "@/components/admin/DemoStoreForm";
import { GenerateDemoStoreCard } from "@/components/admin/GenerateDemoStoreCard";
import { env } from "@/lib/env";
import { painReelLinks } from "@/lib/pain-reels";
import { AuthError, requirePlatformRole } from "@/lib/rbac";
import { appBaseUrl } from "@/lib/storefront-razorpay";
import { BRAND_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";
export const metadata = { title: `Build a demo store — ${BRAND_NAME}` };

/** /admin/demo-stores/new — any platform ADMIN or SALES user builds a prospect's demo store (lib/demo-store-form.ts). */
export default async function NewDemoStorePage() {
  let senderName: string | null;
  let senderIsFounder: boolean;
  try {
    const { user } = await requirePlatformRole("SALES");
    senderName = user.name;
    senderIsFounder = user.role === "SUPER_ADMIN";
  } catch (err) {
    if (err instanceof AuthError) notFound();
    throw err;
  }

  return (
    <>
      <header className="mx-auto mb-6 max-w-3xl">
        <h1 className="font-display text-3xl font-bold text-foreground">Build a demo store</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          A store with the seller&apos;s dishes and sample orders, owned by the internal demo account until they claim
          it. Nothing is sent to the seller, and payments always go to demo@upi.
        </p>
      </header>
      <main id="main" className="mx-auto max-w-3xl space-y-8">
        <GenerateDemoStoreCard />
        <h2 className="font-display text-xl font-bold text-foreground">Or enter the details yourself</h2>
        <DemoStoreForm
          senderName={senderName}
          senderIsFounder={senderIsFounder}
          reels={painReelLinks(env.PAIN_REEL_BASE_URL, appBaseUrl())}
        />
      </main>
    </>
  );
}
