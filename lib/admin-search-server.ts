import { billQueryOf, type AdminSearchResult } from "@/lib/admin-search";
import { listAdminVendors } from "@/lib/admin-vendors";
import { prisma } from "@/lib/prisma";
import { storesWithLiveGrant } from "@/lib/support-access-server";
import { supportViewHref } from "@/lib/support-view";

const storeHref = (slug: string) => `/admin/vendors?q=${encodeURIComponent(slug)}`;

/**
 * Stores (name, slug, store or owner email: `listAdminVendors`) or, for a bill-shaped query, orders.
 * Bill numbers are only unique per store, so every store holding one is listed. An order links to the
 * support view only while the store has a live grant, else to the store in /admin/vendors.
 */
export async function searchAdmin(q: string): Promise<AdminSearchResult> {
  const bill = billQueryOf(q);

  if (!bill) {
    const vendors = (await listAdminVendors(q)).slice(0, 5);
    return {
      stores: vendors.map((v) => ({ id: v.id, name: v.name, slug: v.slug, isDemo: v.isDemo, href: storeHref(v.slug) })),
      orders: [],
    };
  }

  const rows = await prisma.transaction.findMany({
    where: { billNumber: { startsWith: bill }, isSample: false },
    select: {
      billNumber: true,
      totalPaise: true,
      paymentStatus: true,
      createdAt: true,
      vendorId: true,
      vendor: { select: { name: true, slug: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 10,
  });
  const granted = await storesWithLiveGrant([...new Set(rows.map((r) => r.vendorId))]);

  return {
    stores: [],
    orders: rows.map((r) => ({
      billNumber: r.billNumber,
      storeName: r.vendor.name,
      storeSlug: r.vendor.slug,
      totalPaise: r.totalPaise,
      paymentStatus: r.paymentStatus,
      placedAt: r.createdAt.toISOString(),
      href: granted.has(r.vendorId)
        ? supportViewHref(r.vendorId, { tab: "orders", bill: r.billNumber })
        : storeHref(r.vendor.slug),
    })),
  };
}
