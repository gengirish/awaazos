import { StaffRole } from "@prisma/client";
import { strToU8, zipSync } from "fflate";

import {
  ACCOUNT_MODEL,
  NOMINEE_MODEL,
  SETTINGS_MODEL,
  STORE_MODEL,
  STORE_TABLES,
  readmeText,
  selectFor,
  tableCsv,
  type ExportTable,
  type ExportedStore,
} from "@/lib/data-export";
import { prisma } from "@/lib/prisma";

/**
 * Database side of Settings → Account → Download my data. Rules (which
 * columns, which stores, what stays out) are in `lib/data-export.ts`; the
 * route is `GET /api/me/export`.
 */

const PAGE = 1000;

type RowDelegate = {
  findMany(args: {
    where: Record<string, unknown>;
    select: Record<string, true>;
    orderBy: { id: "asc" };
    take: number;
    skip?: number;
    cursor?: { id: string };
  }): Promise<Record<string, unknown>[]>;
};

function delegateFor(model: string): RowDelegate {
  const key = model.charAt(0).toLowerCase() + model.slice(1);
  const delegate = (prisma as unknown as Record<string, RowDelegate | undefined>)[key];
  if (!delegate) throw new Error(`No Prisma delegate for ${model}`);
  return delegate;
}

/** Every row of one table for one store, a page at a time, oldest id first. */
export async function storeTableRows(table: ExportTable, vendorId: string): Promise<Record<string, unknown>[]> {
  const delegate = delegateFor(table.model);
  const select = { ...selectFor(table), id: true as const };
  const rows: Record<string, unknown>[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await delegate.findMany({
      where: table.scope(vendorId),
      select,
      orderBy: { id: "asc" },
      take: PAGE,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    });
    rows.push(...page);
    if (page.length < PAGE) return rows;
    cursor = String(page[page.length - 1]!.id);
  }
}

/** Stores this user can export: those where they are an active OWNER, oldest first. */
export async function exportableStores(userId: string): Promise<(ExportedStore & { id: string })[]> {
  const memberships = await prisma.staffMember.findMany({
    where: { userId, role: StaffRole.OWNER, isActive: true },
    orderBy: { createdAt: "asc" },
    select: { vendor: { select: { id: true, name: true, slug: true } } },
  });
  return memberships.map((m) => m.vendor);
}

function jsonFile(value: unknown): Uint8Array {
  return strToU8(`${JSON.stringify(value, null, 2)}\n`);
}

/**
 * The whole export as ZIP bytes: README.txt, account.json, and for each store
 * the user owns stores/<slug>/store.json plus one CSV per table. Every store
 * query is scoped by that store's id.
 */
export async function buildDataExport(
  userId: string,
  now: Date = new Date(),
): Promise<{ zip: Uint8Array; storeCount: number; rowCount: number }> {
  const [user, memberships, stores, nominees] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: selectFor(ACCOUNT_MODEL) }),
    prisma.staffMember.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
      select: { role: true, isActive: true, createdAt: true, vendor: { select: { name: true, slug: true } } },
    }),
    exportableStores(userId),
    prisma.dataNominee.findMany({ where: { userId }, orderBy: { position: "asc" }, select: selectFor(NOMINEE_MODEL) }),
  ]);
  if (!user) throw new Error("Unauthorized");

  const files: Record<string, Uint8Array> = {};
  files["account.json"] = jsonFile({
    account: user,
    stores: memberships.map((m) => ({
      store: m.vendor.name,
      storeLink: m.vendor.slug,
      role: m.role,
      active: m.isActive,
      since: m.createdAt,
    })),
    nominees,
  });

  let rowCount = 0;
  for (const store of stores) {
    const dir = `stores/${store.slug}`;
    const [profile, settings] = await Promise.all([
      prisma.vendor.findUnique({ where: { id: store.id }, select: selectFor(STORE_MODEL) }),
      prisma.vendorSettings.findUnique({ where: { vendorId: store.id }, select: selectFor(SETTINGS_MODEL) }),
    ]);
    files[`${dir}/store.json`] = jsonFile({ store: profile, settings });
    // One table at a time: a big store's export should not hold many pooled
    // connections at once.
    for (const table of STORE_TABLES) {
      const rows = await storeTableRows(table, store.id);
      rowCount += rows.length;
      files[`${dir}/${table.file}`] = strToU8(tableCsv(table, rows));
    }
  }

  files["README.txt"] = strToU8(
    readmeText({ email: String(user.email ?? ""), now, stores: stores.map(({ name, slug }) => ({ name, slug })) }),
  );

  // README first so it is the first thing a ZIP viewer lists.
  const ordered: Record<string, Uint8Array> = { "README.txt": files["README.txt"]! };
  for (const [name, bytes] of Object.entries(files)) if (name !== "README.txt") ordered[name] = bytes;

  return { zip: zipSync(ordered, { level: 6, mtime: now }), storeCount: stores.length, rowCount };
}
