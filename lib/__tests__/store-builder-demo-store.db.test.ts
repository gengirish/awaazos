/**
 * Store builder → createDemoStore — DB integration test. Runs only with DROPS_DB_TEST=1
 * against a THROWAWAY Postgres (never production); `npm run test:drops:db`.
 *
 * Checks the additive demo-store fields the store builder needs (tagline, theme, item
 * description, demoExpiresAt) and that a draft's commit plan creates a real demo store.
 */
import { randomBytes } from "node:crypto";

import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const ENABLED = process.env.DROPS_DB_TEST === "1";

vi.hoisted(() => {
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
});

const TAG = randomBytes(4).toString("hex");
const ACTOR = `admin:test-sb-${TAG}`;

describe.skipIf(!ENABLED)("store builder demo store — DB integration", () => {
  let prisma: PrismaClient;
  let demo: typeof import("@/lib/demo-store");
  let schema: typeof import("@/lib/demo-store-schema");
  let commit: typeof import("@/lib/store-builder/commit-map");
  let draftMap: typeof import("@/lib/store-builder/draft-map");
  let fixtures: typeof import("@/tests/store-builder/fixtures/extractions");
  const ownerEmail = `demo-owner-sb-${TAG}@example.test`;
  const ref = (name: string) => `s${TAG}-${name}`;

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
      throw new Error("store-builder-demo-store.db.test refuses to run against a non-local DATABASE_URL");
    }
    process.env.DEMO_OWNER_EMAIL = ownerEmail;
    ({ prisma } = await import("@/lib/prisma"));
    demo = await import("@/lib/demo-store");
    schema = await import("@/lib/demo-store-schema");
    commit = await import("@/lib/store-builder/commit-map");
    draftMap = await import("@/lib/store-builder/draft-map");
    fixtures = await import("@/tests/store-builder/fixtures/extractions");
  });

  afterAll(async () => {
    if (!prisma) return;
    const vendors = await prisma.vendor.findMany({
      where: { OR: [{ demoExternalRef: { startsWith: `s${TAG}-` } }, { demoExternalRef: { startsWith: `sb-${TAG}` } }] },
      select: { id: true },
    });
    const ids = vendors.map((v) => v.id);
    await prisma.receipt.deleteMany({ where: { vendorId: { in: ids } } });
    await prisma.transaction.deleteMany({ where: { vendorId: { in: ids } } });
    await prisma.vendor.deleteMany({ where: { id: { in: ids } } });
    await prisma.user.deleteMany({ where: { email: ownerEmail } });
    await prisma.demoAuditLog.deleteMany({ where: { actor: ACTOR } });
    await prisma.$disconnect();
  });

  it("writes tagline, theme, item description and demoExpiresAt", async () => {
    const input = schema.demoStoreCreateSchema.parse({
      external_ref: ref("fields"),
      profile: { name: `SB Fields ${TAG}`, category: "home_bakery", tagline: "  Small   batch bakes ", theme: "green" },
      items: [{ name: "Brownie", price_paise: 8_000, description: "Fudgy, eggless" }],
    });
    const expires = new Date(Date.now() + 14 * 24 * 3600_000);
    const res = await demo.createDemoStore(input, ACTOR, { demoExpiresAt: expires });
    expect(res.created).toBe(true);
    const v = await prisma.vendor.findUniqueOrThrow({
      where: { id: res.store_id },
      select: {
        demoExpiresAt: true,
        settings: { select: { tagline: true, theme: true } },
        menuItems: { select: { name: true, description: true } },
      },
    });
    expect(v.demoExpiresAt?.getTime()).toBe(expires.getTime());
    expect(v.settings).toMatchObject({ tagline: "Small batch bakes", theme: "green" });
    expect(v.menuItems).toEqual([{ name: "Brownie", description: "Fudgy, eggless" }]);
  });

  it("without the new fields, the store keeps the defaults (backward compatible)", async () => {
    const input = schema.demoStoreCreateSchema.parse({
      external_ref: ref("plain"),
      profile: { name: `SB Plain ${TAG}` },
      items: [{ name: "Brownie", price_paise: 8_000 }],
    });
    const res = await demo.createDemoStore(input, ACTOR);
    const v = await prisma.vendor.findUniqueOrThrow({
      where: { id: res.store_id },
      select: { demoExpiresAt: true, settings: { select: { tagline: true, theme: true } } },
    });
    expect(v.demoExpiresAt).toBeNull();
    expect(v.settings).toMatchObject({ tagline: null, theme: "orange" });
  });

  it("a draft's commit plan creates the demo store", async () => {
    const draft = draftMap.extractionToDraft(fixtures.jewelleryFromProductPhotos);
    const plan = commit.draftToCommitPlan(draft, `${TAG}draft`);
    const res = await demo.createDemoStore(plan.input, ACTOR, { demoExpiresAt: new Date(Date.now() + 86_400_000) });
    const v = await prisma.vendor.findUniqueOrThrow({
      where: { id: res.store_id },
      select: {
        stallType: true,
        settings: { select: { theme: true, tagline: true } },
        menuItems: { select: { name: true, priceInPaise: true, description: true } },
      },
    });
    expect(v.stallType).toBe("OTHER");
    expect(v.settings).toMatchObject({ theme: "blue", tagline: null });
    expect(v.menuItems.length).toBe(plan.input.items.length);
    expect(v.menuItems.every((m) => !m.description?.includes("@"))).toBe(true);
    // Idempotent on the draft's external ref.
    const again = await demo.createDemoStore(plan.input, ACTOR);
    expect(again).toMatchObject({ created: false, store_id: res.store_id });
  });
});
