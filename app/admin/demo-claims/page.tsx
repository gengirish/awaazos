import { notFound } from "next/navigation";

import { AdminNav } from "@/components/admin/AdminNav";
import { EmptyState } from "@/components/ui/empty-state";
import { BRAND_NAME } from "@/lib/brand";
import { formatIstDateTime } from "@/lib/datetime";
import { atHandle } from "@/lib/demo-claim-verify";
import { ourInstagramHandle } from "@/lib/demo-claim-sender";
import { listPendingInstagramClaims } from "@/lib/demo-claim-verify-server";
import { AuthError, requirePlatformRole } from "@/lib/rbac";

import { ConfirmInstagramClaim } from "./ConfirmInstagramClaim";

export const dynamic = "force-dynamic";
export const metadata = { title: `Store claims — ${BRAND_NAME}` };

/** Until AdminNav lists this page, it passes its own href through the nav's type. */
const CURRENT = "/admin/demo-claims" as unknown as Parameters<typeof AdminNav>[0]["current"];

/**
 * /admin/demo-claims — platform ADMIN+ (404 for anyone else, SALES included).
 * Store-builder demo store claims waiting on an Instagram DM: the admin who
 * received the DM from the store's account enters the code it carried
 * (lib/demo-claim-verify-server.ts). We never read Instagram ourselves.
 */
export default async function DemoClaimsPage() {
  let user: Awaited<ReturnType<typeof requirePlatformRole>>["user"];
  try {
    ({ user } = await requirePlatformRole("ADMIN"));
  } catch (err) {
    if (err instanceof AuthError) notFound();
    throw err;
  }
  const pending = await listPendingInstagramClaims();
  const ours = atHandle(ourInstagramHandle());

  return (
    <div className="min-h-screen bg-background p-4 pb-10 md:p-6">
      <a href="#main" className="sr-only focus:not-sr-only">
        Skip to claims
      </a>
      <header className="mx-auto mb-6 max-w-3xl">
        <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Internal · Outreach</p>
        <h1 className="mt-1 font-display text-3xl font-bold text-foreground">Store claims by Instagram</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          A merchant claiming a demo store was given a code to DM from the store&apos;s Instagram account to{" "}
          {ours || "our Instagram account (DEMO_CLAIM_INSTAGRAM_HANDLE is not set)"}. When the DM arrives, check it
          came from the handle shown, then enter the code it carried. Only then can they take the store.
        </p>
        <AdminNav current={CURRENT} superAdmin={user.role === "SUPER_ADMIN"} sales={false} />
      </header>

      <main id="main" className="mx-auto max-w-3xl">
        {pending.length === 0 ? (
          <EmptyState title="No claims waiting" description="Instagram claim requests appear here for 48 hours." />
        ) : (
          <ul className="space-y-4">
            {pending.map((p) => (
              <li key={p.id} className="rounded-lg border bg-card p-4 shadow-xs sm:p-5">
                <h2 className="text-lg font-semibold text-foreground">{p.storeName}</h2>
                <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                  <dt className="text-muted-foreground">DM must come from</dt>
                  <dd className="font-medium">{atHandle(p.storeInstagram) || "—"}</dd>
                  <dt className="text-muted-foreground">Asked</dt>
                  <dd>{formatIstDateTime(p.requestedAt)}</dd>
                  <dt className="text-muted-foreground">Code expires</dt>
                  <dd>{formatIstDateTime(p.expiresAt)}</dd>
                  <dt className="text-muted-foreground">Store</dt>
                  <dd>
                    <a href={`/s/${p.slug}`} className="underline underline-offset-4" target="_blank" rel="noopener noreferrer">
                      /s/{p.slug}
                    </a>
                  </dd>
                </dl>
                <ConfirmInstagramClaim id={p.id} handle={atHandle(p.storeInstagram)} attemptsLeft={p.attemptsLeft} />
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}
