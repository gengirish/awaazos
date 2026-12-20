import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { rupeesToPaise } from "@/lib/currency";
import { effectiveDropStatus } from "@/lib/drops";
import { canSeeCost, hideCost } from "@/lib/item-cost";
import { takeCostField } from "@/lib/item-cost-schema";
import { recordStockCount } from "@/lib/inventory-server";
import { ON_MENU, dropBlocksArchive } from "@/lib/menu-archive";
import { hasStockFields, menuStockFieldsSchema, splitStockFields } from "@/lib/menu-stock";
import { withStockLeft } from "@/lib/menu-stock-server";
import { deduplicateSlug, generateSlug } from "@/lib/menu-suggestions";
import { prisma } from "@/lib/prisma";
import { AuthError, requireVendorRole } from "@/lib/rbac";
import { menuItemUpdateSchema, normaliseMenuDescription, parseAliasesCsv, parseTagsCsv } from "@/lib/zod-menu";
import { REAL_PRICE } from "@/lib/sample-price";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function withVendorCookie(res: NextResponse, slug: string | null) {
  if (slug) {
    res.cookies.set("awz_vendor", slug, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    });
  }
  return res;
}

/** A count sent for an item that has sizes / colours; rolls the update back. */
class HasVariantsError extends Error {}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const ctx = await requireVendorRole("CASHIER", undefined, req);
    // Stock keys have their own schema (lib/menu-stock.ts); a body may carry only them.
    const taken = takeCostField(await req.json());
    // Cost is for MANAGER and up (lib/item-cost.ts rule 2); from anyone else it is ignored.
    const seesCost = canSeeCost(ctx.staff.role);
    const cost = seesCost ? taken.cost : undefined;
    const { stock, rest } = splitStockFields(taken.rest);
    const stockFields = menuStockFieldsSchema.parse(stock);
    // A body may carry only stock keys, only a cost, or both.
    const extrasOnly =
      (hasStockFields(stockFields) || taken.cost !== undefined) &&
      rest !== null &&
      typeof rest === "object" &&
      Object.keys(rest).length === 0;
    const body = extrasOnly ? {} : menuItemUpdateSchema.parse(rest);

    const data: Record<string, unknown> = {};
    if (body.name !== undefined) {
      data.name = body.name;
      // Regenerate slug when the name changes, preserving uniqueness.
      const siblings = await prisma.menuItem.findMany({
        where: { vendorId: ctx.vendor.id, NOT: { id: params.id } },
        select: { slug: true },
      });
      const existingSlugs = new Set(
        siblings.map((r) => r.slug).filter((s): s is string => s !== null),
      );
      data.slug = deduplicateSlug(generateSlug(body.name), existingSlugs);
    }
    if (body.priceInRupees !== undefined) {
      data.priceInPaise = rupeesToPaise(body.priceInRupees);
      Object.assign(data, REAL_PRICE);
    }
    if (body.aliasesCsv !== undefined) data.aliases = parseAliasesCsv(body.aliasesCsv);
    if (body.tagsCsv !== undefined) data.tags = parseTagsCsv(body.tagsCsv);
    if (body.emoji !== undefined) data.emoji = body.emoji;
    if (body.category !== undefined) data.category = body.category;
    if (body.hsnCode !== undefined) {
      const hsn = body.hsnCode?.trim();
      data.hsnCode = hsn ? hsn.toUpperCase() : null;
    }
    if (body.isPopular !== undefined) data.isPopular = body.isPopular;
    if (body.isAvailable !== undefined) data.isAvailable = body.isAvailable;
    // Storefront visibility only — the counter POS ignores it.
    if (body.showOnline !== undefined) data.showOnline = body.showOnline;
    if (body.unit !== undefined) data.unit = body.unit;
    if (body.description !== undefined) data.description = normaliseMenuDescription(body.description);
    if (body.details !== undefined) data.details = body.details;
    // Json columns take DbNull, not null, to clear.
    if (body.highlights !== undefined) data.highlights = body.highlights ?? Prisma.DbNull;
    if (body.foodType !== undefined) data.foodType = body.foodType;
    if (body.sortOrder !== undefined) data.sortOrder = body.sortOrder;
    // `null` clears the photo. The blob itself is removed by
    // DELETE /api/menu/[id]/image, which is the path the UI uses.
    if (body.imageUrl !== undefined) data.imageUrl = body.imageUrl;
    if (stockFields.lowStockAt !== undefined) data.lowStockAt = stockFields.lowStockAt;
    if (cost !== undefined) data.costInPaise = cost;

    try {
      const vendorId = ctx.vendor.id;
      const updated = await prisma.$transaction(async (tx) => {
        // Also the tenant check: P2025 for another vendor's id, before any count is written.
        // A deleted item (lib/menu-archive.ts) can't be edited back onto the menu.
        let row = await tx.menuItem.update({
          where: { id: params.id, vendorId, ...ON_MENU },
          data: data as Prisma.MenuItemUpdateInput,
        });
        if (stockFields.stockQty !== undefined) {
          // An item with sizes / colours counts them, not itself (lib/item-variants.ts rule 4).
          if (
            stockFields.stockQty !== null &&
            (await tx.itemVariant.count({ where: { menuItemId: row.id, vendorId } })) > 0
          ) {
            throw new HasVariantsError();
          }
          // A new count (or null = stop tracking) moves stockCountedAt (lib/inventory.ts rule 2).
          await recordStockCount(tx, vendorId, row.id, stockFields.stockQty);
          row = await tx.menuItem.findUniqueOrThrow({ where: { id: row.id, vendorId } });
        }
        const [withStock] = await withStockLeft(tx, vendorId, [row]);
        return seesCost ? withStock : hideCost(withStock);
      });
      const res = NextResponse.json({ data: updated });
      return withVendorCookie(res, ctx.setVendorCookie);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2025") {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      if (e instanceof HasVariantsError) {
        return NextResponse.json({ error: "has_variants" }, { status: 409 });
      }
      throw e;
    }
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid input", issues: err.issues }, { status: 400 });
    }
    if (err instanceof Error && err.message.includes("Rupee amount")) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("[api/menu PATCH]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * Delete an item (lib/menu-archive.ts): it is archived, not removed, so old bills,
 * drops and stock records keep resolving. MANAGER and up, the same bar as the
 * /menu tab: there is no undo, and a cashier can still mark an item sold out.
 */
export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const ctx = await requireVendorRole("MANAGER", undefined, req);
    const vendorId = ctx.vendor.id;
    const now = new Date();

    // Another vendor's id, an unknown one and an already deleted item all read the same.
    const item = await prisma.menuItem.findFirst({
      where: { id: params.id, vendorId, ...ON_MENU },
      select: { id: true },
    });
    if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });

    // Rule 3: a drop sells its items whatever isAvailable says, so a pre-order that is
    // a draft, opens later or is taking orders keeps the item until it is removed there.
    const drops = await prisma.drop.findMany({
      where: { vendorId, status: { in: ["DRAFT", "OPEN"] }, items: { some: { menuItemId: item.id } } },
      select: { id: true, title: true, status: true, opensAt: true, closesAt: true },
      orderBy: { closesAt: "asc" },
    });
    const blocking = drops.filter((d) => dropBlocksArchive(effectiveDropStatus(d, now)));
    if (blocking.length > 0) {
      return NextResponse.json(
        { error: "in_open_drop", drops: blocking.map((d) => ({ id: d.id, title: d.title })) },
        { status: 409 },
      );
    }

    const { count } = await prisma.menuItem.updateMany({
      where: { id: item.id, vendorId, ...ON_MENU },
      data: { archivedAt: now, isAvailable: false },
    });
    if (count === 0) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const res = NextResponse.json({ success: true });
    return withVendorCookie(res, ctx.setVendorCookie);
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[api/menu DELETE]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
