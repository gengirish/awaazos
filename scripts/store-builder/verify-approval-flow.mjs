// Browser half of the local store-builder check (seed with verify-approval-flow.ts first).
// Opens the preview, signs in as the draft owner, opens the approval screen, presses Approve,
// and saves screenshots. Local only.
//
//   node scripts/store-builder/verify-approval-flow.mjs <seed.json> <out-dir> [base=http://localhost:3100]
import { readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { chromium } from "playwright";

const [seedPath, outDir, base = "http://localhost:3100"] = process.argv.slice(2);
if (!seedPath || !outDir) {
  console.error("usage: verify-approval-flow.mjs <seed.json> <out-dir> [base]");
  process.exit(2);
}
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) {
  console.error("refusing a non-local base URL");
  process.exit(1);
}
const seed = JSON.parse(readFileSync(seedPath, "utf8"));
mkdirSync(outDir, { recursive: true });

const executablePath = process.env.PW_CHROMIUM_PATH || undefined;
const browser = await chromium.launch(executablePath ? { executablePath } : {});
const page = await browser.newPage({ viewport: { width: 420, height: 900 }, deviceScaleFactor: 1 });
const shot = (name) => page.screenshot({ path: join(outDir, name), fullPage: true });

// 1. Preview link, no session.
await page.goto(seed.previewUrl);
await shot("1-preview.png");

// 2. Approval screen while signed out → sign-in.
await page.goto(seed.approvalUrl);
console.log("signed-out approval url →", new URL(page.url()).pathname);

// 3. Sign in as the owner, back to the approval screen.
await page.goto(`${base}/sign-in?callbackUrl=${encodeURIComponent(seed.approvalUrl)}`);
await page.fill("#email", seed.email);
await page.fill("#password", seed.password);
await Promise.all([page.waitForURL((u) => !u.pathname.startsWith("/sign-in"), { timeout: 20_000 }), page.click("button[type=submit]")]);
await page.goto(seed.approvalUrl);
await shot("2-approval-screen.png");

// 4. Approve.
const approve = page.getByRole("button", { name: /approve revision/i });
await approve.click();
await page.waitForLoadState("networkidle");
await page.waitForTimeout(1000);
await shot("3-approved.png");
console.log("approved page text:", (await page.locator("main").innerText()).slice(0, 300).replace(/\s+/g, " "));

await browser.close();
