#!/usr/bin/env node
/**
 * Renders the store-builder's synthetic test images with the preinstalled Playwright Chromium
 * (no `playwright install`, no network). Everything is invented: no real people, no real
 * business, phone numbers only in the reserved-looking +91 99999 xxxxx range
 * (SAMPLE_PHONE_PATTERN in lib/demo-store-schema.ts).
 *
 *   node scripts/store-builder/make-test-images.mjs
 *
 * Output: tests/store-builder/images/0*.{png,jpg}. Ground truth: tests/store-builder/images/README.md.
 */
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(here, "../../tests/store-builder/images");
mkdirSync(OUT, { recursive: true });

const BASE = `<!doctype html><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:"DejaVu Sans",Arial,sans-serif;background:#fff;color:#222}
</style>`;

const profile = `${BASE}<style>
.wrap{width:420px;padding:16px;background:#fff}
.top{display:flex;align-items:center;gap:18px}
.avatar{width:86px;height:86px;border-radius:50%;background:radial-gradient(circle at 40% 40%,#f8c8d8,#c2185b);display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;font-size:30px;font-family:Georgia,serif}
.stats{display:flex;gap:18px;text-align:center;font-size:13px}
.stats b{display:block;font-size:17px}
.handle{font-weight:700;font-size:18px;margin-bottom:10px}
.name{font-weight:700;margin-top:12px}
.bio{font-size:14px;line-height:1.45;margin-top:4px}
.btn{margin-top:12px;display:flex;gap:8px}
.btn div{flex:1;background:#efefef;border-radius:8px;padding:7px;text-align:center;font-size:13px;font-weight:600}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:3px;margin-top:16px}
.post{height:128px;color:#fff;font-weight:700;font-size:13px;display:flex;flex-direction:column;justify-content:flex-end;padding:7px;text-shadow:0 1px 2px #0008}
</style><div class="wrap">
<div class="handle">sugarloaf.homebakes</div>
<div class="top"><div class="avatar">SL</div>
<div class="stats"><div><b>86</b>posts</div><div><b>2,140</b>followers</div><div><b>312</b>following</div></div></div>
<div class="name">Sugarloaf Home Bakes</div>
<div class="bio">Eggless home bakery 🎂 Indiranagar, Bengaluru<br>Custom cakes · brownies · cookies<br>Pre-order 24 hrs before · Pickup &amp; delivery<br>WhatsApp to order: +91 99999 01234</div>
<div class="btn"><div>Follow</div><div>Message</div><div>WhatsApp</div></div>
<div class="grid">
<div class="post" style="background:linear-gradient(#8d5524,#4e2a0f)">Chocolate Truffle Cake<br>₹650 / 500 g</div>
<div class="post" style="background:linear-gradient(#d4a373,#9c6644)">Walnut Brownie Box (6)<br>₹420</div>
<div class="post" style="background:linear-gradient(#f4a261,#e76f51)">Choco Chip Cookies<br>₹300 / 250 g</div>
<div class="post" style="background:linear-gradient(#e9c46a,#c9a227)">Lemon Tea Cake ₹380</div>
<div class="post" style="background:linear-gradient(#ffafcc,#cd6f8f)">Red Velvet Jar ₹180</div>
<div class="post" style="background:linear-gradient(#90be6d,#43aa8b)">New flavours soon!</div>
</div></div>`;

const menuCard = `${BASE}<style>
.card{width:640px;padding:36px 44px;background:#fdf6e3;border:10px solid #7b3f00}
h1{font-family:Georgia,serif;text-align:center;color:#7b3f00;font-size:34px}
.sub{text-align:center;font-size:15px;margin:6px 0 22px;color:#555}
h2{font-size:18px;color:#7b3f00;border-bottom:2px solid #7b3f00;margin:18px 0 8px;padding-bottom:3px}
.row{display:flex;justify-content:space-between;font-size:18px;padding:5px 0}
.foot{margin-top:22px;text-align:center;font-size:14px;color:#555}
</style><div class="card">
<h1>Annapurna Tiffins</h1>
<div class="sub">Homemade · Koramangala · Order by 9 pm for next-day lunch</div>
<h2>Meals</h2>
<div class="row"><span>Veg Thali</span><span>₹180</span></div>
<div class="row"><span>Rajma Chawal</span><span>₹140</span></div>
<div class="row"><span>Curd Rice</span><span>₹90</span></div>
<div class="row"><span>Paneer Butter Masala + 3 Roti</span><span>₹220</span></div>
<h2>Snacks</h2>
<div class="row"><span>Poha</span><span>₹60</span></div>
<div class="row"><span>Masala Dosa</span><span>₹110</span></div>
<div class="row"><span>Samosa (2 pcs)</span><span>₹40</span></div>
<div class="row"><span>Gulab Jamun</span><span>Ask for price</span></div>
<div class="foot">Call / WhatsApp +91 99999 04567</div>
</div>`;

const product = `${BASE}<style>
.scene{width:600px;height:450px;background:linear-gradient(#e8efe6,#c9d6c3);position:relative;overflow:hidden}
.jar{position:absolute;left:170px;top:90px;width:200px;height:270px;border-radius:30px 30px 24px 24px;background:linear-gradient(90deg,#c58b2a,#f2c14e,#c58b2a)}
.lid{position:absolute;left:180px;top:60px;width:180px;height:44px;border-radius:10px;background:#3d5a40}
.label{position:absolute;left:190px;top:170px;width:160px;padding:12px;background:#fffbe9;border-radius:8px;text-align:center;font-weight:700;color:#3d5a40}
.tag{position:absolute;left:390px;top:250px;transform:rotate(-8deg);background:#fff;border:2px solid #b5651d;border-radius:6px;padding:10px 14px;font-size:20px;font-weight:700;color:#b5651d}
</style><div class="scene"><div class="lid"></div><div class="jar"></div>
<div class="label">Wild Forest Honey<br><span style="font-weight:400;font-size:13px">Raw · 500 g</span></div>
<div class="tag">₹475</div></div>`;

const card = `${BASE}<style>
.vc{width:700px;height:400px;background:#fff;border:1px solid #ccc;display:flex}
.l{width:230px;background:#2e7d32;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;font-family:Georgia,serif}
.logo{width:110px;height:110px;border-radius:50%;border:4px solid #fff;display:flex;align-items:center;justify-content:center;font-size:40px}
.r{padding:40px;font-size:18px;line-height:1.7}
.r h1{font-size:28px;color:#2e7d32;margin-bottom:6px}
</style><div class="vc"><div class="l"><div class="logo">GL</div><div style="margin-top:12px">since 2019</div></div>
<div class="r"><h1>Green Leaf Herbals</h1>
<div>Handmade soaps &amp; herbal hair oils</div>
<div>Jayanagar 4th Block, Bengaluru</div>
<div>📞 +91 99999 07890</div>
<div>Instagram: @greenleaf.herbals</div>
<div>Orders on WhatsApp · Delivery across Bengaluru</div></div></div>`;

const blurry = menuCard.replace("<style>", "<style>.card{filter:blur(9px)}");

const noBusiness = `${BASE}<style>
.l{width:640px;height:420px;background:linear-gradient(#87ceeb 0%,#fde2b5 55%,#6b8f4e 56%,#3e5f2c 100%);position:relative;overflow:hidden}
.sun{position:absolute;left:420px;top:120px;width:90px;height:90px;border-radius:50%;background:#ffb347}
.m1{position:absolute;left:-60px;top:150px;border-left:220px solid transparent;border-right:220px solid transparent;border-bottom:130px solid #5b6b7a}
.m2{position:absolute;left:220px;top:170px;border-left:200px solid transparent;border-right:200px solid transparent;border-bottom:110px solid #6f7f8c}
</style><div class="l"><div class="sun"></div><div class="m1"></div><div class="m2"></div></div>`;

const shots = [
  ["01-profile-screenshot.png", profile, "png"],
  ["02-menu-photo.jpg", menuCard, "jpeg"],
  ["03-product-photo.jpg", product, "jpeg"],
  ["04-visiting-card.jpg", card, "jpeg"],
  ["05-blurry.jpg", blurry, "jpeg"],
  ["06-no-business.jpg", noBusiness, "jpeg"],
];

// The preinstalled browser may be a different build than this Playwright expects: fall back to
// it explicitly (PW_CHROMIUM_PATH wins) instead of running `playwright install`.
async function launch() {
  try {
    return await chromium.launch();
  } catch (e) {
    const candidates = [process.env.PW_CHROMIUM_PATH, "/opt/pw-browsers/chromium_headless_shell", "/opt/pw-browsers/chromium"].filter(Boolean);
    const exe = candidates.find((c) => existsSync(c));
    if (!exe) throw e;
    return chromium.launch({ executablePath: exe });
  }
}

const browser = await launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1.5 });
  for (const [name, html, type] of shots) {
    await page.setContent(html, { waitUntil: "load" });
    const el = await page.$("body > div");
    const file = path.join(OUT, name);
    await el.screenshot({ path: file, type, ...(type === "jpeg" ? { quality: 82 } : {}) });
    console.log("wrote", path.relative(process.cwd(), file));
  }
} finally {
  await browser.close();
}
