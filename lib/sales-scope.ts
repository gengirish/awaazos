/**
 * What a SALES user (a sales intern, invited on /admin/admins) may touch: the
 * demo stores they built themselves. Ownership is the demo-store audit log's
 * "create" row (`actor` = "admin:<User.id>", lib/admin-api.ts), matched on the
 * vendor as well as the ref, so a ref deleted and rebuilt by someone else
 * doesn't stay theirs. A store made from their own Store Builder draft
 * (`StoreDraft.ownerUserId`, audit actor "mcp:<keyId>" or "user:<id>",
 * lib/store-builder/commit-server.ts) is theirs too: the draft's owner is the
 * person, whichever key made it. ADMIN and SUPER_ADMIN pass straight through.
 *
 * Someone else's store answers like a missing one (404); only building on a
 * ref that is already taken says so (409), because the form has to explain it.
 */
import type { UserRole } from "@prisma/client";

import { DemoStoreError } from "@/lib/demo-store";
import { prisma } from "@/lib/prisma";

type Caller = { role: UserRole };

const ADMIN_ACTOR = "admin:";

/** The user id in an "admin:<User.id>" actor, else null. */
function userIdOf(actor: string): string | null {
  return actor.startsWith(ADMIN_ACTOR) && actor.length > ADMIN_ACTOR.length ? actor.slice(ADMIN_ACTOR.length) : null;
}

async function builtBy(actor: string, externalRef: string, vendorId: string): Promise<boolean> {
  const row = await prisma.demoAuditLog.findFirst({
    where: { action: "create", externalRef, vendorId, actor },
    select: { id: true },
  });
  if (row) return true;
  const userId = userIdOf(actor);
  if (!userId) return false;
  const draft = await prisma.storeDraft.findFirst({
    where: { ownerUserId: userId, committedVendorId: vendorId, status: "COMMITTED" },
    select: { id: true },
  });
  return draft !== null;
}

/** Handover, images: a SALES caller must have built this store. */
export async function assertSalesOwnsDemoStore(user: Caller, actor: string, externalRef: string): Promise<void> {
  if (user.role !== "SALES") return;
  const vendor = await prisma.vendor.findUnique({ where: { demoExternalRef: externalRef }, select: { id: true } });
  if (!vendor || !(await builtBy(actor, externalRef, vendor.id))) throw new DemoStoreError(404, "not_found");
}

/** Create: rebuilding your own ref stays idempotent; someone else's lead is refused. */
export async function assertSalesMayBuild(user: Caller, actor: string, externalRef: string): Promise<void> {
  if (user.role !== "SALES") return;
  const vendor = await prisma.vendor.findUnique({ where: { demoExternalRef: externalRef }, select: { id: true } });
  if (vendor && !(await builtBy(actor, externalRef, vendor.id))) throw new DemoStoreError(409, "lead_taken");
}

/**
 * The vendor ids a SALES user's pipeline may list: stores they built on the admin pages
 * (actor "admin:<User.id>") and stores made from their own Store Builder drafts.
 */
export async function demoVendorIdsBuiltBy(actor: string): Promise<string[]> {
  const userId = userIdOf(actor);
  const [rows, drafts] = await Promise.all([
    prisma.demoAuditLog.findMany({
      where: { action: "create", actor, vendorId: { not: null } },
      select: { vendorId: true },
    }),
    userId
      ? prisma.storeDraft.findMany({
          where: { ownerUserId: userId, status: "COMMITTED", committedVendorId: { not: null } },
          select: { committedVendorId: true },
        })
      : Promise.resolve([]),
  ]);
  const ids = new Set<string>();
  for (const r of rows) if (r.vendorId) ids.add(r.vendorId);
  for (const d of drafts) if (d.committedVendorId) ids.add(d.committedVendorId);
  return [...ids];
}
