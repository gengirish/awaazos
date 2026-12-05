import type { Metadata } from "next";
import Image from "next/image";
import { notFound } from "next/navigation";

import { formatINR } from "@/lib/currency";
import { formatIstDateTime } from "@/lib/datetime";
import { lastFourDigits } from "@/lib/phone";
import { loadDraftForPreview } from "@/lib/store-builder/drafts-server";
import type { DraftItem, Field } from "@/lib/store-builder/types";
import { storeThemeAttribute } from "@/lib/store-theme";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * /preview/<draftId>.<token>: a store-builder draft roughly as a buyer would see the store.
 * Public, token-gated (lib/store-builder/preview-token.ts), read-only: it never offers or
 * implies approval — that happens only on /approve/<requestId>, signed in as the owner.
 * Unknown, wrong-token, discarded, committed and expired drafts are all a plain 404.
 * No loading.tsx here (it would turn the 404 into a 200).
 */
export const metadata: Metadata = {
  title: "Draft preview",
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
  referrer: "no-referrer",
};

function SampleBadge() {
  return (
    <span className="inline-flex items-center rounded-full border border-dashed border-awaaz-charcoal/40 px-2 py-0.5 text-xs font-semibold text-awaaz-charcoal/80">
      Sample
    </span>
  );
}

function text(field: Field<string> | undefined): string | null {
  const v = field?.value;
  return typeof v === "string" && v.trim() ? v : null;
}

function isSample(field: Field<unknown> | undefined): boolean {
  return field?.source === "placeholder";
}

function itemPrice(item: DraftItem): string {
  const p = item.pricePaise?.value;
  if (typeof p === "number" && Number.isInteger(p) && p > 0) return formatINR(p);
  const priced = (item.variants ?? []).map((v) => v.pricePaise).filter((n): n is number => typeof n === "number" && n > 0);
  if (priced.length > 0) return `from ${formatINR(Math.min(...priced))}`;
  return "Price to be added";
}

export default async function DraftPreviewPage(props: { params: Promise<{ param: string }> }) {
  const { param } = await props.params;
  const draft = await loadDraftForPreview(param);
  if (!draft) notFound();

  const { profile, items } = draft.data;
  const name = text(profile.name);
  const tagline = text(profile.tagline);
  const area = text(profile.area);
  const phone = text(profile.phone);
  const instagram = text(profile.instagram);
  const theme = storeThemeAttribute(profile.theme?.value ?? null);
  const imageIds = new Set(draft.imageIds);
  const imageSrc = (id: string | null) =>
    id && imageIds.has(id) ? `/api/preview/${encodeURIComponent(param)}/image/${encodeURIComponent(id)}` : null;
  const logo = imageSrc(draft.data.logoImageId);
  const banner = imageSrc(draft.data.bannerImageId);

  const groups = new Map<string, DraftItem[]>();
  for (const item of items) {
    const cat = text(item.category) ?? "Items";
    groups.set(cat, [...(groups.get(cat) ?? []), item]);
  }

  return (
    <div data-theme={theme} className="min-h-screen bg-awaaz-cream/40">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-3 focus:text-sm focus:font-semibold focus:text-primary-foreground"
      >
        Skip to items
      </a>
      <p role="note" className="bg-awaaz-charcoal px-4 py-2 text-center text-sm font-semibold text-white">
        Draft preview — not a live store. Nothing here can be ordered.
      </p>

      <header className="relative overflow-hidden border-b border-border/50 bg-linear-to-b from-primary/20 via-primary/[0.07] to-background">
        {banner ? (
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-28 sm:h-48">
            <Image src={banner} alt="" fill unoptimized sizes="100vw" className="object-cover" />
          </div>
        ) : null}
        <div className={`relative mx-auto max-w-2xl px-4 pb-6 sm:px-6 ${banner ? "pt-20 sm:pt-36" : "pt-6 sm:pt-10"}`}>
          <div className="flex items-center gap-3">
            {logo ? (
              <Image
                src={logo}
                alt=""
                width={72}
                height={72}
                unoptimized
                className="h-16 w-16 shrink-0 rounded-2xl bg-background object-cover shadow-lg ring-4 ring-background"
              />
            ) : (
              <div
                aria-hidden="true"
                className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-primary font-display text-3xl font-bold text-primary-foreground shadow-lg ring-4 ring-background"
              >
                {(name ?? "?").slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <h1 className="flex flex-wrap items-center gap-2 font-display text-2xl font-bold leading-tight text-awaaz-charcoal sm:text-3xl">
                {name ?? "Store name to be added"}
                {isSample(profile.name) ? <SampleBadge /> : null}
              </h1>
              {tagline ? (
                <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                  {tagline}
                  {isSample(profile.tagline) ? <SampleBadge /> : null}
                </p>
              ) : null}
            </div>
          </div>
          <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-1 text-sm text-awaaz-charcoal/80">
            {area ? (
              <div className="flex gap-1">
                <dt className="font-semibold">Area:</dt>
                <dd>{area}</dd>
              </div>
            ) : null}
            {phone ? (
              <div className="flex gap-1">
                <dt className="font-semibold">Phone:</dt>
                {/* Never the full number on a public page. */}
                <dd>ending {lastFourDigits(phone)}</dd>
              </div>
            ) : null}
            {instagram ? (
              <div className="flex gap-1">
                <dt className="font-semibold">Instagram:</dt>
                <dd>@{instagram}</dd>
              </div>
            ) : null}
          </dl>
        </div>
      </header>

      <main id="main" className="mx-auto max-w-2xl px-4 py-6 sm:px-6">
        {items.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border bg-background p-6 text-center text-muted-foreground">
            No items yet.
          </p>
        ) : (
          [...groups.entries()].map(([category, list], gi) => (
            <section key={category} aria-labelledby={`cat-${gi}`} className="mb-6">
              <h2 id={`cat-${gi}`} className="mb-3 font-display text-lg font-bold text-awaaz-charcoal">
                {category}
              </h2>
              <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-background">
                {list.map((item) => {
                  const photo = imageSrc(item.imageId);
                  const price = itemPrice(item);
                  const missing = price === "Price to be added";
                  return (
                    <li key={item.key} className="flex items-center gap-3 p-4">
                      {photo ? (
                        <Image
                          src={photo}
                          alt=""
                          width={56}
                          height={56}
                          unoptimized
                          className="h-14 w-14 shrink-0 rounded-lg object-cover"
                        />
                      ) : null}
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2 font-semibold text-awaaz-charcoal">
                          {text(item.name) ?? "Item name to be added"}
                          {item.placeholder || isSample(item.name) ? <SampleBadge /> : null}
                        </p>
                        {text(item.description) ? (
                          <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{text(item.description)}</p>
                        ) : null}
                        {item.variants?.length ? (
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {item.variants.map((v) => v.label).join(" · ")}
                          </p>
                        ) : null}
                      </div>
                      <p
                        className={
                          missing
                            ? "shrink-0 text-sm font-medium italic text-warning"
                            : "shrink-0 font-semibold tabular-nums text-awaaz-charcoal"
                        }
                      >
                        {price}
                        {text(item.unit) && !missing ? <span className="text-xs font-normal"> / {text(item.unit)}</span> : null}
                      </p>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
        <p className="mt-8 text-center text-xs text-muted-foreground">
          Revision {draft.revision} · this preview stops working {formatIstDateTime(draft.expiresAt)} IST
        </p>
      </main>
    </div>
  );
}
