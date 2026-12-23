import type { Metadata } from "next";
import Link from "next/link";
import { Check, ExternalLink } from "lucide-react";

import { Button } from "@/components/ui/button";
import { BRAND_NAME } from "@/lib/brand";
import { siteUrl } from "@/lib/canonical-host";
import {
  CHOOSE_OTHERS,
  CHOOSE_US,
  COMPARE_CHECKED_ON,
  COMPARE_COLUMNS,
  COMPARE_ROWS,
  COMPARE_SOURCES,
  NO_PUBLIC_PRICE,
  type CompareReason,
} from "@/lib/compare-counter-billing";
import { formatIstDate } from "@/lib/datetime";
import { istDayIso } from "@/lib/json-ld";
import { PLAN_MARKETING } from "@/lib/plan-copy";

const PATH = "/compare/counter-billing";

export const metadata: Metadata = {
  title: `Billing for a shop counter, compared — ${BRAND_NAME}`,
  description: `${BRAND_NAME} next to restaurant POS software, a card machine and a UPI speaker: price, hardware, voice billing, an online store, and where each one is the better choice.`,
  alternates: { canonical: siteUrl(PATH) },
};

const checkedOn = formatIstDate(new Date(istDayIso(COMPARE_CHECKED_ON)));

const linkClass =
  "inline-flex min-h-11 items-center gap-1 font-medium text-foreground underline underline-offset-4 outline-hidden hover:text-primary focus-visible:ring-2 focus-visible:ring-ring";

function ReasonList({ reasons }: { reasons: readonly CompareReason[] }) {
  return (
    <ul className="mt-4 space-y-4">
      {reasons.map((r) => (
        <li key={r.title} className="flex gap-3">
          <Check className="mt-1 size-5 shrink-0 text-primary" aria-hidden />
          <div>
            <p className="font-semibold text-foreground">{r.title}</p>
            <p className="mt-1 text-muted-foreground">{r.detail}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Public comparison page; data and its sourcing rules in lib/compare-counter-billing.ts. */
export default function CompareCounterBillingPage() {
  return (
    <div className="px-4 py-10 sm:px-6 sm:py-14">
      <div className="mx-auto max-w-6xl">
        <h1 className="font-display text-3xl font-bold tracking-tight text-balance text-foreground sm:text-4xl">
          Billing for a shop counter, compared
        </h1>
        <p className="mt-3 max-w-3xl text-muted-foreground">
          A café, sweet shop or small counter is usually offered one of three things: restaurant POS software, a card
          machine, or a UPI speaker. Here is how {BRAND_NAME} sits next to them, including where another option is the
          better pick. Competitor details are from each company&rsquo;s own website, checked on {checkedOn}.
        </p>

        <div
          className="mt-8 overflow-x-auto rounded-xl border border-border"
          role="region"
          aria-labelledby="compare-caption"
          tabIndex={0}
        >
          <table className="w-full min-w-[760px] border-collapse text-left text-sm">
            <caption id="compare-caption" className="sr-only">
              {BRAND_NAME} compared with restaurant POS software, a card machine and a UPI speaker
            </caption>
            <thead>
              <tr className="bg-muted/60">
                <th scope="col" className="w-44 px-4 py-3 font-semibold text-foreground">
                  <span className="sr-only">Feature</span>
                </th>
                {COMPARE_COLUMNS.map((col) => (
                  <th
                    key={col.id}
                    scope="col"
                    className={
                      col.id === "us"
                        ? "bg-primary px-4 py-3 align-top text-primary-foreground"
                        : "px-4 py-3 align-top text-foreground"
                    }
                  >
                    <span className="block font-display text-base font-bold">{col.name}</span>
                    <span
                      className={
                        col.id === "us"
                          ? "block text-xs font-normal text-primary-foreground"
                          : "block text-xs font-normal text-muted-foreground"
                      }
                    >
                      {col.examples}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {COMPARE_ROWS.map((row) => (
                <tr key={row.label} className="border-t border-border">
                  <th scope="row" className="px-4 py-3 align-top font-semibold text-foreground">
                    {row.label}
                  </th>
                  {COMPARE_COLUMNS.map((col) => (
                    <td
                      key={col.id}
                      className={
                        col.id === "us"
                          ? "bg-primary/5 px-4 py-3 align-top text-foreground"
                          : "px-4 py-3 align-top text-muted-foreground"
                      }
                    >
                      {row.cells[col.id]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-muted-foreground sm:hidden">Swipe the table sideways to see every option.</p>

        <div className="mt-12 grid gap-8 md:grid-cols-2">
          <section aria-labelledby="choose-others" className="rounded-xl border border-border p-6">
            <h2 id="choose-others" className="font-display text-xl font-bold text-foreground">
              Choose another option if…
            </h2>
            <ReasonList reasons={CHOOSE_OTHERS} />
          </section>
          <section aria-labelledby="choose-us" className="rounded-xl border border-primary/40 bg-primary/5 p-6">
            <h2 id="choose-us" className="font-display text-xl font-bold text-foreground">
              Choose {BRAND_NAME} if…
            </h2>
            <ReasonList reasons={CHOOSE_US} />
          </section>
        </div>

        <div className="mt-10 flex flex-col gap-3 sm:flex-row sm:items-center">
          <Button asChild size="lg" className="min-h-12 px-8 text-base font-semibold">
            <Link href="/sign-up">{PLAN_MARKETING.STARTER.cta}</Link>
          </Button>
          <Link href="/pricing" className={linkClass}>
            See {BRAND_NAME} plans and prices
          </Link>
        </div>

        <section aria-labelledby="compare-sources" className="mt-14 border-t border-border pt-8">
          <h2 id="compare-sources" className="font-display text-lg font-bold text-foreground">
            Sources
          </h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Checked on {checkedOn}. Prices exclude GST and can change: confirm with the provider before you buy.
          </p>
          <ul className="mt-3 space-y-1 text-sm">
            {COMPARE_SOURCES.map((s) => (
              <li key={s.url}>
                <a href={s.url} target="_blank" rel="noopener noreferrer" className={linkClass}>
                  {s.name}
                  <ExternalLink className="size-3.5" aria-hidden />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
                <span className="text-muted-foreground">: {s.note}.</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-muted-foreground">
            {NO_PUBLIC_PRICE.join(", ")} publish no price list we could find, so the table says &ldquo;on request&rdquo;
            or describes the plan without a number.
          </p>
          <p className="mt-3 text-sm text-muted-foreground">
            Spotted something out of date?{" "}
            <Link href="/contact" className={linkClass}>
              Tell us
            </Link>{" "}
            and we&rsquo;ll fix it.
          </p>
          <p className="mt-3 text-xs text-muted-foreground">
            Petpooja, Razorpay, Pine Labs, PhonePe, Paytm, Zomato and Swiggy are trademarks of their owners. {BRAND_NAME}{" "}
            is not connected with them.
          </p>
        </section>
      </div>
    </div>
  );
}
