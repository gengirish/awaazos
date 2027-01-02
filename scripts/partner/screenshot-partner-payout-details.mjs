#!/usr/bin/env node
/**
 * Screenshots of partner payout details (lib/partner-payout-details.ts) against a
 * LOCAL app: the partner's empty section, a caught account-number slip, the saved
 * masks (after a change to UPI and a PAN), then the admin card's masks with the
 * change warning, the payout form's "on file" lines, and a recorded reveal. Seeds a
 * SUPER_ADMIN and a partner with a login. Refuses any non-local database or app URL.
 * The app needs PARTNER_DETAILS_ENCRYPTION_KEY set.
 *
 *   DATABASE_URL=postgresql://…@localhost/… BASE_URL=http://localhost:3100 \
 *     node scripts/partner/screenshot-partner-payout-details.mjs <out-dir>
 *
 * The email: scripts/partner/render-partner-payout-details-email.ts.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { chromium } from "playwright";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3100";
const DB = process.env.DATABASE_URL ?? "";
const OUT = path.resolve(process.argv[2] ?? "partner-payout-details-shots");
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(DB)) throw new Error("Refusing: DATABASE_URL is not local");
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE_URL)) throw new Error("Refusing: BASE_URL is not local");
mkdirSync(OUT, { recursive: true });

const prisma = new PrismaClient();
const tag = Date.now().toString(36);
const PASSWORD = "Shot-Pass-2026!x";
const hash = await bcrypt.hash(PASSWORD, 10);
const admin = await prisma.user.create({
  data: { email: `admin-${tag}@example.test`, name: "Admin", passwordHash: hash, role: "SUPER_ADMIN" },
});
const partnerUser = await prisma.user.create({
  data: { email: `asha.rao.${tag}@example.test`, name: "Asha Rao", passwordHash: hash },
});
const partner = await prisma.affiliate.create({
  data: {
    code: `asha-${tag}`,
    name: `Asha Rao ${tag}`,
    email: partnerUser.email,
    shareBps: 1000,
    shareMonths: null,
    createdById: admin.id,
    userId: partnerUser.id,
    userLinkedAt: new Date(),
  },
});

const browser = await chromium.launch(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {});
const save = async (target, name) => {
  await target.screenshot({ path: path.join(OUT, `${name}.png`) });
  console.log(`saved ${name}.png`);
};
async function signIn(context, email, to) {
  const page = await context.newPage();
  await page.goto(`${BASE_URL}/sign-in?callbackUrl=${encodeURIComponent(to)}`);
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((u) => u.pathname === to, { timeout: 45_000 });
  return page;
}

// The partner, on a phone.
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: "en-IN" });
const p = await signIn(phone, partnerUser.email, "/partner");
const section = p.getByRole("region", { name: "Payout details" });
await section.scrollIntoViewIfNeeded();
await save(section, "1-partner-empty");

await section.getByRole("radio", { name: "Bank account" }).check();
await section.getByLabel("Account holder's name").fill("Asha Rao");
await section.getByLabel("Account number", { exact: true }).fill("50100123456789");
await section.getByLabel("Account number again").fill("50100123456788");
await section.getByLabel("IFSC").fill("HDFC0001234");
await section.getByRole("button", { name: "Save where we pay you" }).click();
await section.getByText("The two account numbers don't match").waitFor();
await save(section, "2-partner-bank-mismatch");

await section.getByLabel("Account number again").fill("50100123456789");
await section.getByRole("button", { name: "Save where we pay you" }).click();
await section.getByTestId("payto-current").waitFor();
await section.getByRole("button", { name: "Change" }).first().click();
await section.getByRole("radio", { name: "UPI", exact: true }).check();
await section.getByLabel("UPI ID").fill("asha.rao@okhdfc");
await section.getByRole("button", { name: "Save where we pay you" }).click();
await section.getByText("a•••@okhdfc").waitFor();
await section.getByRole("button", { name: "Add PAN" }).click();
await section.getByLabel("PAN", { exact: true }).fill("ABCPR1234K");
await section.getByLabel("Name on the PAN card").fill("Asha Rao");
await section.getByRole("button", { name: "Save PAN and GST" }).click();
await section.getByTestId("tax-current").waitFor();
await save(section, "3-partner-saved");

// The admin, on a laptop.
const laptop = await browser.newContext({ viewport: { width: 1024, height: 900 }, deviceScaleFactor: 2, locale: "en-IN" });
const a = await signIn(laptop, admin.email, "/admin/affiliates");
const card = a.locator("article").filter({ has: a.getByRole("heading", { name: partner.name }) });
const masked = card.getByTestId("payout-details-masked");
await masked.scrollIntoViewIfNeeded();
await save(masked, "4-admin-masked");
await card.locator("summary", { hasText: "Record a payout" }).click();
const form = card.locator("details", { has: a.locator("summary", { hasText: "Record a payout" }) });
await form.scrollIntoViewIfNeeded();
await save(form, "5-admin-payout-form");
await masked.getByRole("button", { name: /payout details/ }).click();
await card.getByTestId("payout-details-revealed").waitFor();
await save(masked, "6-admin-revealed");
const reveals = await prisma.affiliatePayoutDetailsReveal.count({ where: { affiliateId: partner.id } });
console.log(`reveals recorded: ${reveals}`);

await browser.close();
await prisma.$disconnect();
