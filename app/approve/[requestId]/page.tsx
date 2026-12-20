import type { Metadata } from "next";
import { CheckCircle2, Clock, ExternalLink } from "lucide-react";
import { notFound, redirect } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { requireUser } from "@/lib/auth";
import { formatINR } from "@/lib/currency";
import { formatIstDateTime } from "@/lib/datetime";
import { APPROVAL_TTL_MINUTES } from "@/lib/store-builder/constants";
import { loadApprovalForReview, type ApprovalReview } from "@/lib/store-builder/approvals-server";

import { approveRevisionAction } from "./actions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const metadata: Metadata = {
  title: "Approve your store",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * /approve/<requestId>: the owner approves ONE revision of a store-builder draft, signed in.
 * This screen (through ./actions.ts) is the only place an approval is ever recorded. The
 * request id grants nothing: signed out → sign in; signed in as anyone but the draft's
 * owner → the same 404 as an unknown id.
 */

async function sessionUserId(): Promise<string | null> {
  try {
    const { user } = await requireUser();
    return user.id;
  } catch {
    return null;
  }
}

function ApproveForm({ requestId, revision }: { requestId: string; revision: number }) {
  return (
    <form action={approveRevisionAction} className="mt-6">
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="revision" value={revision} />
      <Button type="submit" size="lg" className="w-full min-h-12 text-base sm:w-auto">
        Approve revision {revision}
      </Button>
      <p className="mt-2 text-sm text-muted-foreground">
        Approving lets your assistant create this demo store once, within {APPROVAL_TTL_MINUTES} minutes. Any change
        to the draft after this needs a new approval.
      </p>
    </form>
  );
}

function Summary({ review }: { review: ApprovalReview }) {
  const items = Array.isArray(review.data?.items) ? review.data.items : [];
  return (
    <>
      {review.planError ? (
        <Notice tone="danger" icon className="mt-6">
          {review.planError} Ask your assistant to fix the draft first.
        </Notice>
      ) : null}

      {review.openQuestions.length > 0 || review.itemsWithoutPrice.length > 0 ? (
        <section aria-labelledby="check-heading" className="mt-6">
          <h2 id="check-heading" className="font-display text-lg font-bold text-awaaz-charcoal">
            Check these first
          </h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-awaaz-charcoal">
            {review.itemsWithoutPrice.map((i) => (
              <li key={`np-${i.key}`}>
                <span className="font-semibold">{i.name}</span> has no price, so it will not be added.
              </li>
            ))}
            {review.openQuestions.map((q) => (
              <li key={`q-${q.path}`}>{q.question}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="items-heading" className="mt-6">
        <h2 id="items-heading" className="font-display text-lg font-bold text-awaaz-charcoal">
          Items ({items.length})
        </h2>
        <ul className="mt-2 divide-y divide-border rounded-xl border border-border bg-background">
          {items.map((item) => {
            const price = item.pricePaise?.value;
            return (
              <li key={item.key} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <span className="min-w-0">
                  <span className="font-medium text-awaaz-charcoal">{item.name?.value ?? item.key}</span>
                  {item.placeholder ? <span className="ml-2 text-xs font-semibold text-muted-foreground">(Sample)</span> : null}
                </span>
                <span className={typeof price === "number" ? "shrink-0 tabular-nums" : "shrink-0 italic text-warning"}>
                  {typeof price === "number" ? formatINR(price) : "No price"}
                  {typeof price === "number" && item.priceAssumed ? (
                    <span className="ml-2 text-xs font-semibold text-muted-foreground">(sample price)</span>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      {review.skipped.length > 0 ? (
        <section aria-labelledby="skipped-heading" className="mt-6">
          <h2 id="skipped-heading" className="font-display text-lg font-bold text-awaaz-charcoal">
            Will be left out
          </h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-awaaz-charcoal">
            {review.skipped.map((s) => (
              <li key={`sk-${s.key}`}>
                {s.name} — {s.reason === "no_price" ? "no price" : "sample item"}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <p className="mt-6 text-sm text-muted-foreground">
        The store is created as a demo store: no payments are taken and it is removed automatically unless you claim
        it. This draft stops working {formatIstDateTime(review.draftExpiresAt)} IST.
      </p>
    </>
  );
}

export default async function ApprovePage(props: {
  params: Promise<{ requestId: string }>;
  searchParams: Promise<{ result?: string }>;
}) {
  const { requestId } = await props.params;
  const { result } = await props.searchParams;
  const userId = await sessionUserId();
  if (!userId) redirect(`/sign-in?callbackUrl=${encodeURIComponent(`/approve/${requestId}`)}`);
  const review = await loadApprovalForReview(userId, requestId);
  if (!review) notFound();

  const name = review.storeName ?? "Your store";
  let status: React.ReactNode = null;
  let canApprove = false;
  let approveRevision = review.currentRevision;

  switch (review.state) {
    case "approved":
      status = (
        <div role="status" className="mt-6 flex gap-3 rounded-xl border border-success/40 bg-success/10 p-4 text-awaaz-charcoal">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
          <p>
            <span className="font-semibold">Approved.</span> Go back to your assistant and ask it to finish creating the
            store. This approval works once and expires in {APPROVAL_TTL_MINUTES} minutes
            {review.approvalExpiresAt ? ` (at ${formatIstDateTime(review.approvalExpiresAt)} IST)` : ""}.
          </p>
        </div>
      );
      break;
    case "pending":
    case "approval_expired":
      canApprove = !review.planError;
      if (review.state === "approval_expired") {
        status = (
          <Notice icon className="mt-6">
            Your earlier approval expired before the store was created. Approve again if you still want it.
          </Notice>
        );
      }
      break;
    case "stale_revision":
      canApprove = !review.planError;
      approveRevision = review.currentRevision;
      status = (
        <Notice icon role={result === "stale_revision" ? "alert" : undefined} className="mt-6">
          This request was for revision {review.requestedRevision}, but the draft has changed since. Below is revision{" "}
          {review.currentRevision}. Check it, then approve it if it looks right.
        </Notice>
      );
      break;
    case "request_expired":
      status = (
        <Notice icon className="mt-6">
          This approval link has expired. Ask your assistant for a new one.
        </Notice>
      );
      break;
    case "used":
    case "draft_closed":
      status = (
        <Notice icon className="mt-6">
          {review.draftStatus === "committed"
            ? "The store for this draft has already been created."
            : review.draftStatus === "discarded"
              ? "This draft was discarded."
              : "This draft has expired. Ask your assistant to start a new one."}
        </Notice>
      );
      break;
  }

  return (
    <div className="min-h-screen bg-awaaz-cream/40">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-3 focus:text-sm focus:font-semibold focus:text-primary-foreground"
      >
        Skip to content
      </a>
      <main id="main" className="mx-auto max-w-2xl px-4 py-8 sm:px-6">
        <p className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Approve your store</p>
        <h1 className="mt-1 font-display text-2xl font-bold leading-tight text-awaaz-charcoal sm:text-3xl">{name}</h1>
        <p className="mt-2 text-sm text-awaaz-charcoal/80">
          Revision {approveRevision}
          {review.requestedVia.keyName ? ` · requested by your assistant “${review.requestedVia.keyName}”` : ""}
        </p>
        <p className="mt-1 flex items-center gap-1 text-sm text-muted-foreground">
          <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
          {review.state === "pending" ? `This link works until ${formatIstDateTime(review.requestExpiresAt)} IST.` : null}
          {review.state !== "pending" ? `Draft expires ${formatIstDateTime(review.draftExpiresAt)} IST.` : null}
        </p>

        {status}

        {review.previewUrl ? (
          <a
            href={review.previewUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-4 inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-primary hover:underline"
          >
            See the preview
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        ) : null}

        {review.draftStatus === "open" ? <Summary review={review} /> : null}

        {canApprove ? <ApproveForm requestId={review.requestId} revision={approveRevision} /> : null}
      </main>
    </div>
  );
}
