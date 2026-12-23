import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight } from "lucide-react";

import { BrandLogo } from "@/components/brand/BrandLogo";
import { BRAND_NAME, BRAND_TAGLINE } from "@/lib/brand";
import { siteUrl } from "@/lib/canonical-host";
import { TRIAL_DAYS } from "@/lib/constants";
import { TRIAL_THEN_NOTE } from "@/lib/plan-copy";
import { countTryEvent } from "@/lib/try-funnel";
import { tryStoreEnabled, tryStoreTtlDays } from "@/lib/try-store-server";

// Reads the /try flag at request time, and counts the visit.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const metadata: Metadata = {
  title: `See your online store in about a minute — ${BRAND_NAME}`,
  description:
    "Tell us what you sell in one line and get a demo store with your items, a pre-order with a cut-off and a link to share. Free, no account needed.",
  alternates: { canonical: siteUrl("/offer") },
  // A landing page for ads and bio links, like /try: kept out of search.
  robots: { index: false, follow: false },
};

/**
 * /offer: one page, one offer, one call to action (the instant demo store, /try).
 * No marketing header or footer on purpose, so /try is the only link on it.
 * Same flag as /try: off → 404, so the button never leads to a missing page.
 * Server-rendered with no client JS.
 */
export default function OfferPage() {
  if (!tryStoreEnabled()) notFound();
  countTryEvent("offer_page_view");

  const demoDays = tryStoreTtlDays();

  return (
    <div className="flex min-h-screen flex-col bg-background font-sans text-foreground">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-100 focus:rounded-md focus:bg-awaaz-orange focus:px-4 focus:py-3 focus:text-sm focus:font-semibold focus:text-white focus:shadow-lg focus:outline-hidden focus:ring-2 focus:ring-ring focus:ring-offset-2"
      >
        Skip to main content
      </a>
      <header className="mx-auto w-full max-w-5xl px-6 py-7">
        <BrandLogo size="md" />
      </header>

      <main id="main" className="flex-1">
        <section className="mx-auto flex w-full max-w-5xl flex-wrap items-center gap-16 px-6 pt-8 pb-20 sm:pt-12 sm:pb-24">
          <div className="min-w-0 flex-[1_1_26rem]">
            <p className="text-sm font-bold tracking-widest text-awaaz-orange uppercase">Free · No account needed</p>
            <h1 className="mt-4 font-display text-[2.5rem] leading-[1.04] font-bold tracking-tight text-balance sm:text-6xl">
              See your online store in about a minute.
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground sm:text-xl">
              Tell us what you sell in one line. We make a demo store with your items, a pre-order with a cut-off, and a
              link ready to share on Instagram and WhatsApp.
            </p>
            <div className="mt-9 flex flex-wrap items-center gap-x-5 gap-y-4">
              <OfferCta />
              <p className="text-[0.9375rem] text-muted-foreground">No card. Ready in about a minute.</p>
            </div>
          </div>

          <ExampleStore />
        </section>

        <section aria-labelledby="offer-steps" className="border-t">
          <div className="mx-auto w-full max-w-5xl px-6 py-20">
            <h2 id="offer-steps" className="font-display text-3xl leading-tight font-bold sm:text-[2.125rem]">
              Three steps. No setup.
            </h2>
            <ol className="mt-10 flex flex-wrap gap-10">
              {STEPS.map((step, i) => (
                <li key={step.title} className="min-w-0 flex-[1_1_15rem]">
                  <p aria-hidden="true" className="font-display text-2xl font-bold text-awaaz-orange">
                    {i + 1}
                  </p>
                  <p className="mt-2 text-lg font-bold">{step.title}</p>
                  <p className="mt-2 leading-relaxed text-muted-foreground">{step.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section aria-labelledby="offer-keep" className="bg-awaaz-cream">
          <div className="mx-auto w-full max-w-2xl px-6 py-20 text-center sm:py-24">
            <h2 id="offer-keep" className="font-display text-4xl leading-tight font-bold text-balance text-awaaz-charcoal">
              Like it? Keep it.
            </h2>
            <p className="mx-auto mt-4 max-w-xl text-lg leading-relaxed text-pretty text-awaaz-charcoal">
              Your demo stays up for {demoDays} days. Keep it, and it becomes your store with {TRIAL_DAYS} days free.
            </p>
            <p className="mx-auto mt-2 max-w-xl text-sm text-awaaz-charcoal/80">{TRIAL_THEN_NOTE}</p>
            <div className="mt-8">
              <OfferCta />
            </div>
          </div>
        </section>
      </main>

      <footer className="mx-auto flex w-full max-w-5xl flex-wrap justify-between gap-x-6 gap-y-2 px-6 py-8 text-sm text-muted-foreground">
        <p>
          {BRAND_NAME} · {BRAND_TAGLINE}
        </p>
        <p>Pre-orders and billing for home sellers</p>
      </footer>
    </div>
  );
}

const STEPS = [
  { title: "Pick what you sell", body: "Home food, bakes, or anything else you make and sell from home." },
  { title: "Describe it in a line", body: "“Weekend biryani and desserts, Bengaluru.” That's enough to start." },
  { title: "Share your link", body: "Your store, a pre-order with a cut-off and UPI payment, ready to send." },
] as const;

/** The page's one call to action, used twice. */
function OfferCta() {
  return (
    <Link
      href="/try"
      className="inline-flex min-h-14 items-center gap-2.5 rounded-full bg-awaaz-orange px-7 text-lg font-bold text-white transition hover:brightness-90 focus-visible:ring-2 focus-visible:ring-awaaz-charcoal focus-visible:ring-offset-2 focus-visible:outline-hidden"
    >
      Make my demo store
      <ArrowRight className="h-5 w-5" aria-hidden="true" />
    </Link>
  );
}

/** A drawn store card, captioned as an example (the landing page's rule for mockup stores). */
function ExampleStore() {
  return (
    <figure className="m-0 min-w-0 flex-[0_1_21rem]">
      {/* A drawing, so screen readers get the caption only (as on the landing page mockups). */}
      <div aria-hidden="true" className="rounded-[1.75rem] border bg-card p-5 shadow-xl">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-awaaz-cream font-display text-xl font-bold text-awaaz-orange"
          >
            M
          </div>
          <div className="min-w-0">
            <p className="font-bold">Meera&apos;s Kitchen</p>
            <p className="text-sm text-muted-foreground">Home-cooked, made to order</p>
          </div>
        </div>
        <p className="mt-4 inline-block rounded-full bg-awaaz-orange px-3 py-1.5 text-sm font-bold text-white">
          Pre-order · closes Fri, 6 pm
        </p>
        <ul className="mt-4 divide-y border-y">
          {EXAMPLE_ITEMS.map((item) => (
            <li key={item.name} className="flex justify-between gap-3 py-3 text-[0.9375rem]">
              <span>{item.name}</span>
              <span className="font-bold">{item.price}</span>
            </li>
          ))}
        </ul>
        <div className="mt-4 flex h-12 items-center justify-center rounded-xl bg-awaaz-charcoal text-[0.9375rem] font-bold text-white"
        >
          Pay by UPI
        </div>
      </div>
      <figcaption className="mt-3 text-center text-sm text-muted-foreground">An example demo store</figcaption>
    </figure>
  );
}

// Display strings for the drawing only, not prices anything computes with.
const EXAMPLE_ITEMS = [
  { name: "Paneer butter masala", price: "₹220" },
  { name: "Veg biryani", price: "₹180" },
  { name: "Gulab jamun (4)", price: "₹90" },
] as const;
