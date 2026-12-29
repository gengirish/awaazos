#!/usr/bin/env node
/**
 * Screenshots of the partner terms flow (lib/partner-terms.ts) against a LOCAL app:
 * /partner-terms, /partner before and after accepting, /partner/statement, and the
 * statement saved as PDF. Seeds one partner, one referred store with a charge, and
 * one payout. Refuses any non-local database or app URL.
 *
 *   PARTNER_TERMS_ACCEPTING=1 npm run build && npx next start -p 3100   # in another shell
 *   DATABASE_URL=postgresql://…@localhost/… BASE_URL=http://localhost:3100 \
 *     node scripts/partner/screenshot-partner-terms.mjs <out-dir>
 *
 * PW_CHROMIUM_PATH points Playwright at a pre-installed browser when its own isn't there.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { chromium } from "playwright";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3100";
const DB = process.env.DATABASE_URL ?? "";
const OUT = path.resolve(process.argv[2] ?? "partner-terms-shots");
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(DB)) throw new Error("Refusing: DATABASE_URL is not local");
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE_URL)) throw new Error("Refusing: BASE_URL is not local");
mkdirSync(OUT, { recursive: true });

const prisma = new PrismaClient();
const tag = Date.now().toString(36);
const PASSWORD = "Shot-Pass-2026!x";
const DAY = 86_400_000;

async function seed() {
  const user = await prisma.user.create({
    data: { email: `asha-${tag}@example.test`, name: "Asha Rao", passwordHash: await bcrypt.hash(PASSWORD, 10) },
  });
  const partner = await prisma.affiliate.create({
    data: {
      code: `asha-${tag}`,
      name: "Asha Rao",
      shareBps: 1000,
      shareMonths: null,
      createdById: "screenshot-script",
      userId: user.id,
      userLinkedAt: new Date(),
    },
  });
  const res = await fetch(`${BASE_URL}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: `kitchen-${tag}@example.test`,
      password: PASSWORD,
      acceptedTerms: true,
      acceptedPrivacy: true,
      name: "Store Owner",
      stallName: "Meera's Home Kitchen",
      storeHandle: `meera-${tag}`,
      stallType: "HOME_KITCHEN",
      phone: "+919876543210",
    }),
  });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${await res.text()}`);
  const { vendorId } = await res.json();
  await prisma.affiliateReferral.create({ data: { vendorId, affiliateId: partner.id, shareBps: 1000, shareMonths: null } });
  for (const ageDays of [70, 40]) {
    const t = `${tag}_${ageDays}`;
    await prisma.subscriptionEvent.create({
      data: {
        vendorId,
        razorpayEventId: `evt_shot_${t}`,
        event: "subscription.charged",
        subscriptionId: `sub_shot_${tag}`,
        paymentId: `pay_shot_${t}`,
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
      recordedById: "screenshot-script",
    },
  });
  return user;
}

const user = await seed();
const browser = await chromium.launch(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {});
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: "en-IN" });
await context.addInitScript(() => window.localStorage.setItem("awz_cookie_pref_v1", "accepted"));
const page = await context.newPage();
const shot = async (name, opts = {}) => {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), ...opts });
  console.log(`saved ${name}.png`);
};

await page.goto(`${BASE_URL}/partner-terms`);
await shot("1-partner-terms-public", { fullPage: true });

await page.goto(`${BASE_URL}/sign-in?callbackUrl=%2Fpartner`);
await page.getByLabel(/email/i).fill(user.email);
await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
await page.getByRole("button", { name: /sign in/i }).click();
await page.waitForURL((u) => u.pathname === "/partner", { timeout: 45_000 });
const section = page.getByRole("region", { name: "Your partner terms" });
await section.scrollIntoViewIfNeeded();
await section.screenshot({ path: path.join(OUT, "2-partner-terms-to-accept.png") });
console.log("saved 2-partner-terms-to-accept.png");

await section.getByRole("checkbox").check();
await section.getByRole("button", { name: "Accept the partner terms" }).click();
await section.getByText("on ").first().waitFor();
await page.waitForTimeout(300);
await section.screenshot({ path: path.join(OUT, "3-partner-terms-accepted.png") });
console.log("saved 3-partner-terms-accepted.png");

await page.goto(`${BASE_URL}/partner/statement`);
await shot("4-statement-phone", { fullPage: true });
await page.setViewportSize({ width: 1024, height: 900 });
await shot("5-statement-desktop", { fullPage: true });
await page.emulateMedia({ media: "print" });
await page.pdf({ path: path.join(OUT, "6-statement.pdf"), format: "A4", printBackground: true, margin: { top: "16mm", bottom: "16mm", left: "14mm", right: "14mm" } });
console.log("saved 6-statement.pdf");

await browser.close();
await prisma.$disconnect();
