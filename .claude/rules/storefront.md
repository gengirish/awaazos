---
description: Public storefront surface (/s, /r, /d, /c, /api/s, webhooks): rules every public route follows, moved from CLAUDE.md
paths: ["app/s/**","app/r/**","app/d/**","app/c/**","app/(marketing)/**","app/api/s/**","app/api/d/**","app/api/webhooks/**","components/storefront/**","components/marketing/**","components/rider/**","lib/storefront*.ts","lib/store-*.ts","lib/item-photos*.ts","lib/item-detail.ts","lib/instagram.ts","lib/whatsapp-community.ts","lib/community*.ts","lib/customer-auth.ts","lib/proof-stories.ts"]
---

<!-- Generated from .cursor/rules/storefront.mdc by scripts/sync-agent-rules.mjs. Edit the source, then re-run. -->

# Public storefront surface (/s

Moved out of CLAUDE.md so it loads only when matching files are in play. CLAUDE.md keeps the cross-cutting rules.

The exception to "every protected handler starts with `requireVendorRole`" is the **public
storefront surface** — unauthenticated, and no longer read-only (buyers place pre-orders):

| Surface | What |
| --- | --- |
| `/s/[slug]` | Menu + open drops + checkout |
| `/s/[slug]/p/[itemId]` | Product link: the store page with that item's detail sheet open, its own title and preview image (`lib/storefront-product.ts`); an item not on sale shows the store with a notice, never a 404 |
| `/s/[slug]/preorder/[dropId]` | Pre-order link: the store page showing that drop only (no other drops, no everyday menu), its own title and preview image of that drop's items (`lib/storefront-drop.ts`, `docs/DROP_LINK_PLAN.md`); a drop the page wouldn't list shows the store with a notice, never a 404; `noindex` |
| `/s/[slug]/o/[token]` | Buyer's order page (status, UPI pay, "I've paid" claim) |
| `/s/[slug]/account` | Signed-in buyer's own orders/profile, and Delete my account (`DELETE /api/s/customer/profile`: the `Customer`, its sessions and sign-in links; orders keep their details, `customerId` set null — decided 2026-12-15) |
| `/r/[token]` | Customer receipt page (see "Receipt module"; not gated on `publishStorefront`) |
| `/d/[token]` + `POST /api/d/[token]` | Rider's "Delivered" link (see "Delivery handoff"; not gated on `publishStorefront`) |
| `/survey` + `POST /api/survey` | Public seller survey: collects answers; shows back only the visitor's own top pain, with its pain-point Reel (see "Owner survey"; no store involved) |
| `/c/[slug]` | Community page: links to the listed stores of one housing society (see "Community pages") |
| `/api/s/**` | Order placement, UTR submit, "I've received my order", order rating, vendor-Razorpay and vendor-Cashfree start/verify, buyer magic-link auth |
| `/api/webhooks/razorpay-orders/[vendorId]` | Per-vendor Razorpay webhook (vendor's own secret) |
| `/api/webhooks/razorpay-partner` | Partner-app webhook for "Connect Razorpay" stores (platform secret) |
| `/api/webhooks/cashfree-partner` | Partner webhook for "Connect Cashfree" stores: payment success and unlink (platform secret) |

Rules every one of them follows:

- The store link is `Vendor.slug`, chosen by the owner: the sign-up form's "Store link" field
  (pre-filled from the store name, live availability from `GET /api/auth/store-handle`, public and
  IP-limited) and Settings → Online store → Store link (`PATCH /api/vendor { slug }`, OWNER, 409
  `store_handle_taken`). Rules in `lib/store-handle.ts` (3–40 chars, `[a-z0-9-]`, reserved words);
  a register call without `storeHandle` still gets the random-suffix slug from `lib/store-slug.ts`
  (demo stores, e2e helper). Changing the link retires the old one at once — nothing redirects — and
  the `awz_vendor` cookie (it holds the slug) is re-set by the PATCH response.
- Gated on `VendorSettings.publishStorefront` (default `false`); not opted in → **404, not 403**.
  A store-builder demo store past `Vendor.demoExpiresAt` is gone the same way: every public lookup spreads
  `notExpiredDemoWhere()` (`lib/demo-guard.ts`) beside the publish gate, computed per read (null = never expires).
  A store made at `/try` (`Vendor.selfServeDemo` set) gets `TryStoreBanner` instead of the claim link: its maker
  (their httpOnly `awz_try` cookie, compared on the server with `selfServeDemo.creatorTokenHash`, never rendered)
  sees Edit name and prices, Keep and Share, everyone sees Report (`docs/TRY_STORE.md`).
- Prisma `select` is a hand-written allowlist. `Vendor.phone` / `Vendor.email` never appear.
- Store banner and logo (`Vendor.bannerUrl` / `logoUrl`): OWNER-only `POST`/`DELETE /api/vendor/banner`
  and `/api/vendor/logo` (`lib/store-image.ts`), edited in Settings → Online store. Upload rules (4 MB,
  JPEG/PNG/WebP, validate before Blob) are shared with menu photos in `lib/blob-image.ts`; the browser
  shrinks photos first (`lib/image-downscale.ts`). No Blob token → 503. The banner is decorative
  (`alt=""`); without one the header keeps its theme gradient. A background tile
  (`Vendor.backgroundUrl`, `/api/vendor/background`, same rules, seller's own routes only, not demo stores)
  repeats across `/s/[slug]` under a wash of the page colour (`storeBackgroundStyle`, `lib/store-background.ts`).
- The seller's own UPI QR picture (`Vendor.upiQrUrl`, `/api/vendor/upi-qr`, same rules and routes as the
  logo, uploaded in setup's payment step and Settings → Payments) is a fallback, never the lead: the QR we draw
  from `upiId` stays first (on the order page it carries the amount and bill ref), and `StoreOwnUpiQr` folds
  the picture under it ("QR didn't work?") on the store's "Scan to pay" and the order page. Shown only beside a
  UPI ID, never on demo stores; it is not a way to pay on its own (`hasPaymentMethod` ignores it).
- Store colour (`VendorSettings.theme`, `lib/store-theme.ts`) and tagline (`VendorSettings.tagline`,
  `lib/store-tagline.ts`) are OWNER settings in Settings → Online store via `PATCH /api/vendor`. The
  tagline is one line under the store name, the link-preview description and a line on the share
  image. `MenuItem.description` (≤ 200 chars, item form) is one line under the item's name. Neither
  reaches the voice prompt (`stableMenuJson()` selects its fields). A goods store (`storeKind() ===
  "goods"`) lists items as a photo gallery (two columns); a kitchen keeps the rows.
- **Link-preview cards** (`/s/<slug>/share-card`, `/s/<slug>/p/<itemId>/share-card`, rules in `lib/share-card.ts`): never an `opengraph-image.tsx` file (Next serves it at a fixed URL, cached immutable for a year, so WhatsApp kept the first card). The page's `og:image` carries `?v=<hash of what the card draws>` from data it already loaded; the route ignores `v` and draws the current card with a 5-minute cache. A new card input must join the version. Photos and logos reach a card only through `storeLogoDataUrl` (`lib/og-parts.tsx`), which tells PNG from JPEG by the bytes, never the Content-Type (a PNG served as image/jpeg made Satori 500 mid-stream). A pre-order card draws its first four items as photo tiles when any photo loads, else text rows.
- **Store QR card** (`/s/<slug>/qr-card`, rules in `lib/store-qr-card.ts`): a 1080×1350 PNG of the store's colour, logo,
  name and a QR of the plain store link (`appBaseUrl()`, never a channel tag) with the AwaazDo mic tile over its centre
  (error correction H), plus the wordmark drawn from outlines (`lib/brand-wordmark-paths.ts`: passing Satori a font drops
  its Latin default). Same gate as the page (`loadStoreApp`), 404 on a miss, 5-minute cache. The store page's own Share
  (`ShareStoreButton qrCard`, loaded on first tap for the bundle budget) and `/store`'s Share and "Show QR code" open
  `StoreQrDialog`: the card, "Share image" (file + link, fetched when the sheet opens so iOS keeps the gesture), "Save
  image", "Copy link". An item's Share stays a plain link share.
- **Item detail sheet** (`components/storefront/ItemDetailSheet.tsx`, plan in `docs/PRODUCT_PAGE_PLAN.md`):
  tapping an item's name or photo, on any list (menu, pre-order, read-only), opens a sheet with the big
  photo (tap → full size), discount-first price, sizes, stock, the whole description, the offers it
  counts toward (`offersForItem`) and how it is handed over and paid for (`lib/item-detail.ts`, from what
  the page already loaded: no new query). Like checkout, it is portalled to `<body>`, outside the page's
  `data-theme`, so it takes the store's `theme` and sets its own. It is rendered by the list that owns the cart (`MenuOrder`,
  `DropOrder`), so its Add is the row's stepper; a read-only menu (`ReadOnlyMenuRow`) has no Add. The address
  follows the sheet (`components/storefront/item-detail-url.ts`): a tap pushes `/s/<slug>/p/<menuItemId>` (the item
  id, never `MenuItem.slug`, which a rename changes), Back closes it, and the query string (`src`) is kept both ways.
  The seller's `/menu` card has "Copy link for Instagram" (`?src=ig`) and WhatsApp (`?src=wa`) once the store is published.
- **Several photos per item** (`lib/item-photos.ts`, database side `lib/item-photos-server.ts`): up to 6.
  `MenuItem.imageUrl` stays the cover and is always the first photo; the rest are `MenuItemImage` rows, so the
  POS, voice, receipts and link previews read nothing new. Only the detail sheet shows them, as a swipeable gallery
  (`ItemPhotoGallery`, scroll-snap). The item form saves each change at once (`GET`/`POST /api/menu/[id]/images`,
  `DELETE …/images/[imageId]` with `cover` for the cover, `PUT …/images/order`, CASHIER, compound scope); every
  change rewrites the whole list under a row lock on the item, and removing the cover moves the next photo up.
  A colour may point at one of these photos (`ItemVariant.imageUrl`, `lib/item-variants.ts` rule 8): picking it on the
  store shows that photo; removing the photo clears the link.
- **Highlights, details and the veg mark** (`lib/item-highlights.ts`, zod-free; request schemas in `lib/zod-menu.ts`):
  `MenuItem.highlights` (≤ 6 label / value pairs, refused rather than cut, read leniently by `storedHighlights`),
  `details` (≤ 1000 chars, line breaks kept; `description` keeps its one-line job) and `foodType` (`VEG | NON_VEG |
  EGG`, null = not said), edited in the item form (`ItemDetailFields`) and sent with POST / PATCH `/api/menu`. The
  sheet shows highlights as a two-column list, then the details. The mark (`FoodMark`, the FSSAI shapes plus a word,
  never colour alone) shows on rows and in the sheet for food stores only. None of it reaches the voice prompt.
- **Sample prices** (`MenuItem.priceIsSample`, `lib/sample-price.ts`): a placeholder price nobody from the store wrote
  (an assumed store-builder price, a /try suggestion) reads "Sample price" after the price (`ItemPrice` / `ItemPriceHero`
  `sample`, popular tiles), and one line above the store says so (`samplePriceNotice`). A real price clears it.
- **List polish** (step 5 of `docs/PRODUCT_PAGE_PLAN.md`): rows and tiles show a sale discount first (`ItemPrice`,
  "↓20% ~~₹399~~ ₹319"); a clothing store's gallery tiles are 3:4 (`ItemPhoto portrait`). Past 12 menu items the menu
  gets a sort (`lib/catalogue-sort.ts`, `CatalogueSort.tsx`): our order, price both ways (what the card shows), newest;
  any but "Our order" is one list without headings (the jump bar's category links and the category rail hide);
  remembered per store in localStorage. "Ordered 25+ times" (`lib/item-ordered-count.ts`, one `groupBy` per render in
  `loadOrderedCounts`, last 30 days, stock-taking orders, no samples or gifts) shows in steps 10+ / 25+ / 50+ / 100+,
  never the number, never on demo stores, never sets `isPopular`.
- **Category rail** (`components/storefront/StoreCategoryRail.tsx`): with 2+ menu categories they leave the sticky
  bar (which keeps search, Top, Pre-order, Share) for a rail fixed on the left of the everyday items, phones included
  (76 px, each category's first photo or emoji over its name; `md:max-w-4xl` page from there). A tap is a plain
  `#anchor` link to the `CategoryHeading`; the entry being read is `aria-current="location"` plus a bar, from a scroll
  listener (no timer). It shows only headings that are on the page, so search hides emptied categories and a sort hides
  the rail. One category keeps the pills in the bar. Pre-orders stay full width above the rail.
- **Order by voice**: the sticky bar's mic fills the page's carts, all on the buyer's device. Rules in `voice-pipeline.mdc`.
- The vendor's WhatsApp number reaches a public page only through `buyerWhatsappNumber()`
  (`lib/storefront-order.ts`): `VendorSettings.whatsappNumber`, and only once the vendor opts in
  with `acceptWhatsappOrders` (default `false`; Settings → Online orders). A saved number is not
  consent — onboarding pre-fills it from the sign-up phone.
- The `/s/[slug]` header has two contact links. WhatsApp goes through `storeWhatsappNumber()`
  (same file) and its own opt-in, `showWhatsappOnStore` (default `false`) — every visitor sees it,
  not only buyers, so `acceptWhatsappOrders` does not imply it. Instagram is
  `VendorSettings.instagramHandle` (Settings → Online store), stored bare and linked only through
  `instagramProfileUrl()` (`lib/instagram.ts`); saving a handle publishes it.
- The seller's own WhatsApp group invite or channel (`VendorSettings.whatsappCommunityUrl`, Settings → Online
  store) shows as "Join our WhatsApp group" / "Follow our WhatsApp channel" in the `/s/[slug]` header and on the
  buyer's order page. Only `chat.whatsapp.com/<code>` and `whatsapp.com/channel/<id>` are accepted, stored
  canonical and rendered only through `whatsappCommunityLink()` (`lib/whatsapp-community.ts`). Buyers join it
  themselves: we never send to it, so there is no bulk messaging and no buyer number leaves our database.
- Order pages are keyed on `Transaction.orderToken` alone (192-bit random, `generateOrderToken()`),
  always looked up together with the slug's `vendorId`. Never expose or accept a transaction `id`.
- Every write is IP rate-limited (`makeLimiter` in `lib/ratelimit.ts`; buyer login also per-email).
- Each store installs as **its own app** for buyers (`lib/store-app.ts`): `app/s/[slug]/layout.tsx` swaps the root
  (seller) manifest for `/s/<slug>/manifest.webmanifest` (`id`/`scope`/`start_url` = `/s/<slug>`, store name and
  colour) and icons from `/s/<slug>/app-icon/<180|192|512>`, both behind the publish gate. `StoreInstall` (store page
  and order page, not demo stores) is a view over `useInstallPrompt`, with its own per-store close; inside Instagram on
  Android it offers "Open in Chrome". Never link the root manifest from `/s/**`: buyers would install the seller app.
- No `loading.tsx` under `app/s` or `app/r`: it streams the page, so `notFound()` would answer 200
  instead of 404. `not-found.tsx` / `error.tsx` there read no data and say the same thing for every miss.
- The buyer's device remembers recent orders in localStorage (`components/storefront/recent-orders.ts`:
  token, bill number, date — never PII). The order page refreshes on tab-visible / `pageshow` and a
  "Check for update" button, never on a timer.
- No buyer PII (phone, name, address, UTR, email) in logs, Sentry or error bodies.
- The order webhook can't verify HMAC before *any* DB read — the secret is per vendor — so it
  reads exactly one column (the encrypted webhook secret) first, and nothing else until verified.
  Unknown vendor and bad signature are indistinguishable (both 400).

## Community pages (`/c/[slug]`)

One public page per housing society ("SDG Home Kitchens") linking to the stores of the home kitchens
living there. Rules in `lib/community.ts` (read its header), queries in `lib/community-server.ts`.
A directory, not a marketplace: no cross-store cart, search, ranking or reviews; every card links to
`/s/<slug>`. A platform ADMIN creates the page and invites stores on `/admin/communities`
(`/api/admin/communities/**`); an invite lists nothing until the store's OWNER taps Join in
Settings → Online store (`POST` / `DELETE /api/vendor/communities/[id]`, own row only, else 404).
The page shows a store only while it is accepted, active, `publishStorefront` and not `isDemo`, with
the storefront header allowlist (name, type, city, logo, slug). Pre-order state comes from the drops'
times on each render — no timers. `noindex`: it names a residential society.

## Landing page (`/`)

`components/marketing/`. Prices and the "from ₹X" anchor come from `lib/plan-copy.ts` (`TRIAL_THEN_NOTE`), never a
literal; the trial is on Starter and ends with nothing charged (`TRIAL_END_NOTE`). Customer stories come from
`lib/proof-stories.ts` and render only with `permission: true` (the owner agreed), with a link to their live store
and our own `summary` line; `quote` is only ever the owner's words; the hero's mockup stores are captioned as examples. The FAQ (`lib/marketing-faq.ts`, native
`<details>`, also on `/pricing`) states only what ships. `e2e/contrast.spec.ts` runs axe's
contrast rule here, on a store page and on checkout. The `(marketing)` layout must stay static.

**robots.txt and sitemap.xml** (`app/robots.ts`, `app/sitemap.xml/route.ts`, rules in the headers of `lib/robots.ts` and
`lib/sitemap.ts`): excluded from the middleware matcher (Auth.js cookies would stop the CDN caching the sitemap, so every
crawl would wake Neon); an old host serves them too, with the canonical Sitemap line. The sitemap
lists our own pages, served `/v/` Reels, and every listed store (`isActive`, not demo, `publishStorefront`) with items on sale
plus one `/p/<itemId>` per item; never a `noindex` page. A new public page joins `STATIC_SITEMAP_PATHS` or stays out on
purpose. robots.txt disallows the seller app and token pages but never a `noindex` page (Google must fetch it to see it).

**Comparison page** (`/compare/counter-billing`, data and rules in the header of `lib/compare-counter-billing.ts`): us next to
restaurant POS software, a card machine and a UPI speaker, for offline counters choosing a POS; linked from `/pricing`. A
competitor fact comes only from that company's own page in `COMPARE_SOURCES`, as of `COMPARE_CHECKED_ON` (no official figure →
"on request" / "not listed"); our prices from plan-copy; "Choose another option if…" stays. Recheck every 90 days.

**Contact page** (`/contact`, rules in `lib/contact-message.ts`): business details from `lib/business-contact.ts` (also
`BusinessDetails` on the legal pages) and a form; `POST /api/contact` (IP-limited, honeypot) emails `SUPPORT_EMAIL` and
stores nothing, 503 `not_sent` when AgentMail didn't send.

**Reaching us** (`lib/support-contact.ts`, constants in `lib/business-contact.ts`): WhatsApp +91 85559 60837, hello@awaazdo.store,
Instagram @awaazdo.store. Every support link goes through `supportWhatsappUrl(topic, storeSlug?)`, whose first message names
the screen and, for a signed-in seller, the public store link (never buyer details): the landing button and footer, `/contact`,
Help and Settings, and the "contact us" lines on billing, Razorpay keys and forgot password. Buyer pages never link to us (a
buyer's contact is the store), except the privacy notice: checkout and the account page link to `/legal/privacy#buyers`
(`lib/buyer-privacy.ts`, the DPDP notice: the store is the Data Fiduciary, we are its processor, Terms "Buyers' personal data"). Seller emails carry the same line and Reply-To hello@; buyer sign-in emails don't.

**Pain-point Reels** (`lib/pain-reels.ts`, data in `content/pain-reels/reels.ts`, plan `docs/PAIN_REELS_APP_PLAN.md`): the
"Sound familiar?" row on `/` (`components/marketing/PainReels.tsx`) and one static page per Reel at `/v/<id>`
(`generateStaticParams`, `dynamicParams = false`, public in `lib/auth.config.ts`). Films live in the public Blob folder
`PAIN_REEL_BASE_URL` (`npm run pain-reels:publish`); unset → no row and every `/v` page 404s. Read at build: a change
needs a redeploy. The row is poster links only (no player on `/`); the page's `<video>` is `preload="none"`. Demo films
only, for sellers, never shown to buyers. A Reel that plays a Help film reads that film's `HELP_VIDEOS` lines as its
transcript; any other carries its own `lines`.
