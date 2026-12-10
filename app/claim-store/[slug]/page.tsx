import { notFound, redirect } from "next/navigation";

import { BRAND_NAME } from "@/lib/brand";
import { currentClaimant, getClaimStatus } from "@/lib/demo-claim-verify-server";
import { DemoStoreError } from "@/lib/demo-store";

import { ClaimStoreFlow } from "./_components/ClaimStoreFlow";

export const dynamic = "force-dynamic";
export const metadata = { title: `Claim this store · ${BRAND_NAME}`, robots: { index: false, follow: false } };

/**
 * /claim-store/<slug>: a signed-in merchant proves the store-builder demo store
 * is theirs (WhatsApp code or Instagram DM), then takes it over
 * (lib/demo-claim-verify-server.ts). 404 unless the store is a live
 * store-builder demo store; outreach demo stores use their /claim/<token> link.
 */
export default async function ClaimStorePage(props: { params: Promise<{ slug: string }> }) {
  const { slug } = await props.params;
  const claimant = await currentClaimant();
  if (!claimant) redirect(`/sign-in?callbackUrl=${encodeURIComponent(`/claim-store/${slug}`)}`);
  let status: Awaited<ReturnType<typeof getClaimStatus>>;
  try {
    status = await getClaimStatus(slug, claimant);
  } catch (err) {
    if (err instanceof DemoStoreError && err.status === 404) notFound();
    throw err;
  }

  return (
    <main id="main" className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-4 px-4 py-12">
      <ClaimStoreFlow initial={status} signedInAs={claimant.email} />
    </main>
  );
}
