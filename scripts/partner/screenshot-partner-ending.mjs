#!/usr/bin/env node
/**
 * Screenshots of ending a partnership (lib/partner-ending.ts) against a LOCAL app:
 * the admin's "End the partnership" form, the ended card, the partner's page and
 * statement afterwards. Seeds a SUPER_ADMIN, a partner with a linked account, one
 * paying store and one payout. Refuses any non-local database or app URL.
 *
 *   npm run build && npx next start -p 3100                       # in another shell
 *   DATABASE_URL=postgresql://…@localhost/… BASE_URL=http://localhost:3100 \
 *     node scripts/partner/screenshot-partner-ending.mjs <out-dir>
 *
 * The final statement email itself: scripts/partner/render-final-statement-email.ts.
 * PW_CHROMIUM_PATH points Playwright at a pre-installed browser when its own isn't there.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { chromium } from "playwright";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3100";
const DB = process.env.DATABASE_URL ?? "";
const OUT = path.resolve(process.argv[2] ?? "partner-ending-shots");
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(DB)) throw new Error("Refusing: DATABASE_URL is not local");
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE_URL)) throw new Error("Refusing: BASE_URL is not local");
mkdirSync(OUT, { recursive: true });

const prisma = new PrismaClient();
const tag = Date.now().toString(36);
const PASSWORD = "Shot-Pass-2026!x";
const DAY = 86_400_000;

async function seed() {
  const hash = await bcrypt.hash(PASSWORD, 10);
  const admin = await prisma.user.create({ data: { email: `admin-${tag}@example.test`, name: "Admin", passwordHash: hash, role: "SUPER_ADMIN" } });
  const user = await prisma.user.create({ data: { email: `asha-${tag}@example.test`, name: "Asha Rao", passwordHash: hash } });
  const partner = await prisma.affiliate.create({
    data: {
      code: `asha-${tag}`,
      name: `Asha Rao ${tag}`,
      shareBps: 1000,
      shareMonths: null,
      createdById: admin.id,
      userId: user.id,
      userLinkedAt: new Date(),
    },
  });
  const vendor = await prisma.vendor.create({
    data: { slug: `meera-${tag}`, name: "Meera's Home Kitchen", ownerName: "Meera", email: `meera-${tag}@example.test`, settings: { create: {} } },
  });
  await prisma.affiliateReferral.create({ data: { vendorId: vendor.id, affiliateId: partner.id, shareBps: 1000, shareMonths: null } });
  for (const ageDays of [70, 10]) {
    await prisma.subscriptionEvent.create({
      data: {
        vendorId: vendor.id,
        razorpayEventId: `evt_end_shot_${tag}_${ageDays}`,
        event: "subscription.charged",
        subscriptionId: `sub_end_shot_${tag}`,
        paymentId: `pay_end_shot_${tag}_${ageDays}`,
        amountPaise: 590_000,
        status: "active",
        createdAt: new Date(Date.now() - ageDays * DAY),
      },
    });
  }
  await prisma.affiliatePayout.create({
    data: {
      affiliateId: partner.id,
      grossPaise: 50_000,
      tdsPaise: 0,
      netPaise: 50_000,
      method: "upi",
      reference: `UTR${tag.toUpperCase()}`,
      paidAt: new Date(Date.now() - 20 * DAY),
      recordedById: admin.id,
    },
  });
  return { admin, user, partner };
}

const { admin, user, partner } = await seed();
const browser = await chromium.launch(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {});

async function signedIn(email, to, viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, locale: "en-IN" });
  const page = await context.newPage();
  await page.goto(`${BASE_URL}/sign-in?callbackUrl=${encodeURIComponent(to)}`);
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((u) => u.pathname === to, { timeout: 45_000 });
  return page;
}
const save = async (locatorOrPage, name, opts = {}) => {
  await locatorOrPage.screenshot({ path: path.join(OUT, `${name}.png`), ...opts });
  console.log(`saved ${name}.png`);
};

const adminPage = await signedIn(admin.email, "/admin/affiliates", { width: 1024, height: 900 });
const card = adminPage.locator("article").filter({ has: adminPage.getByRole("heading", { name: partner.name }) });
await card.locator("summary", { hasText: "End the partnership" }).click();
await card.getByRole("radio", { name: "We are ending it: the conduct rules were broken" }).check();
await card.getByLabel(/Why/).fill("Posted the partner link in WhatsApp groups they are not a member of, after a warning on 10/12/2026.");
await card.getByLabel(/Type .* to confirm/).fill(partner.code);
await card.scrollIntoViewIfNeeded();
await save(card, "1-admin-end-form");
await card.getByRole("button", { name: "End the partnership" }).click();
const dialog = adminPage.getByRole("dialog");
await dialog.waitFor();
await save(adminPage, "2-admin-confirm");
await dialog.getByRole("button", { name: "End the partnership" }).click();
await card.getByText(/^Partnership ended/).waitFor();
await save(card, "3-admin-ended-card");

const partnerPage = await signedIn(user.email, "/partner", { width: 390, height: 844 });
await save(partnerPage, "4-partner-page-ended", { fullPage: false });
await partnerPage.goto(`${BASE_URL}/partner/statement`);
await partnerPage.setViewportSize({ width: 1024, height: 900 });
await save(partnerPage, "5-statement-ended", { fullPage: true });

await browser.close();
await prisma.$disconnect();
