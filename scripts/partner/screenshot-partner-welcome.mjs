#!/usr/bin/env node
/**
 * Screenshots of emailing a partner's sign-in link (lib/partner-welcome.ts) against
 * a LOCAL app: the login section with its two buttons, the confirm dialog showing
 * the address, and the result. Seeds a SUPER_ADMIN and a partner with an email.
 * Refuses any non-local database or app URL. With no AgentMail key the result shows
 * "Couldn't email it", which is what a failed send looks like.
 *
 *   DATABASE_URL=postgresql://…@localhost/… BASE_URL=http://localhost:3100 \
 *     node scripts/partner/screenshot-partner-welcome.mjs <out-dir>
 *
 * The email itself: scripts/partner/render-partner-welcome-email.ts.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { chromium } from "playwright";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3100";
const DB = process.env.DATABASE_URL ?? "";
const OUT = path.resolve(process.argv[2] ?? "partner-welcome-shots");
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(DB)) throw new Error("Refusing: DATABASE_URL is not local");
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE_URL)) throw new Error("Refusing: BASE_URL is not local");
mkdirSync(OUT, { recursive: true });

const prisma = new PrismaClient();
const tag = Date.now().toString(36);
const PASSWORD = "Shot-Pass-2026!x";
const admin = await prisma.user.create({
  data: { email: `admin-${tag}@example.test`, name: "Admin", passwordHash: await bcrypt.hash(PASSWORD, 10), role: "SUPER_ADMIN" },
});
const partner = await prisma.affiliate.create({
  data: {
    code: `asha-${tag}`,
    name: `Asha Rao ${tag}`,
    email: `asha.rao.${tag}@example.test`,
    shareBps: 1000,
    shareMonths: null,
    createdById: admin.id,
  },
});

const browser = await chromium.launch(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {});
const context = await browser.newContext({ viewport: { width: 1024, height: 900 }, deviceScaleFactor: 2, locale: "en-IN" });
const page = await context.newPage();
await page.goto(`${BASE_URL}/sign-in?callbackUrl=${encodeURIComponent("/admin/affiliates")}`);
await page.getByLabel(/email/i).fill(admin.email);
await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
await page.getByRole("button", { name: /sign in/i }).click();
await page.waitForURL((u) => u.pathname === "/admin/affiliates", { timeout: 45_000 });

const save = async (target, name) => {
  await target.screenshot({ path: path.join(OUT, `${name}.png`) });
  console.log(`saved ${name}.png`);
};
const card = page.locator("article").filter({ has: page.getByRole("heading", { name: partner.name }) });
await card.locator("summary", { hasText: "Partner page login" }).click();
const section = card.locator("details", { has: page.locator("summary", { hasText: "Partner page login" }) });
await section.scrollIntoViewIfNeeded();
await save(section, "1-login-section");
await card.getByRole("button", { name: "Email a sign-in link" }).click();
await page.getByRole("dialog").waitFor();
await page.waitForTimeout(400); // let the open animation finish
await save(page, "2-confirm-dialog");
await page.getByRole("dialog").getByRole("button", { name: "Send the email" }).click();
await card.getByRole("status").filter({ hasText: "/partner-invite/" }).waitFor();
await save(section, "3-result");

await browser.close();
await prisma.$disconnect();
