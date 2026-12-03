/**
 * Database side of sitemap.xml (rules in `lib/sitemap.ts`). One query: the listable stores with
 * their items on sale, selecting only slug, id and updatedAt.
 */
import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { SITEMAP_URL_CAP, type SitemapStore } from "@/lib/sitemap";
import { STOREFRONT_MENU_ITEM_WHERE } from "@/lib/storefront-order";

/** Same gate as `/s/[slug]`, and never a demo store (they carry `noindex`). */
const SITEMAP_VENDOR_WHERE = {
  isActive: true,
  isDemo: false,
  settings: { is: { publishStorefront: true } },
} satisfies Prisma.VendorWhereInput;

export async function loadSitemapStores(): Promise<SitemapStore[]> {
  const rows = await prisma.vendor.findMany({
    where: SITEMAP_VENDOR_WHERE,
    orderBy: { createdAt: "asc" },
    take: SITEMAP_URL_CAP,
    select: {
      slug: true,
      updatedAt: true,
      menuItems: {
        where: STOREFRONT_MENU_ITEM_WHERE,
        orderBy: { createdAt: "asc" },
        select: { id: true, updatedAt: true },
      },
    },
  });
  return rows.map((r) => ({ slug: r.slug, updatedAt: r.updatedAt, items: r.menuItems }));
}
