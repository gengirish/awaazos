# Store-builder test images

Synthetic, rendered by `node scripts/store-builder/make-test-images.mjs` (Playwright Chromium, HTML → screenshot).
No real people or businesses; phone numbers are in the reserved-looking `+91 99999 xxxxx` range.
Rendered JPEGs carry no EXIF; the stripper tests craft their own EXIF bytes.

This file is the ground truth for the by-eye check of `tests/store-builder/extract/.last-run/`
(`STORE_BUILDER_LIVE=1 npx vitest run tests/store-builder/extract/live.test.ts`).

| File | Kind | Expected extraction |
| --- | --- | --- |
| `01-profile-screenshot.png` | `profile_screenshot`, usable | name **Sugarloaf Home Bakes**; category `home_bakery`; area Indiranagar, Bengaluru; instagram `sugarloaf.homebakes`; whatsapp `+919999901234` (business); cut-off hint "Pre-order 24 hrs before"; items: Chocolate Truffle Cake ₹650 (unit 500 g), Walnut Brownie Box (6) ₹420, Choco Chip Cookies ₹300 (250 g), Lemon Tea Cake ₹380, Red Velvet Jar ₹180. "New flavours soon!" is not an item. Brand colour pinkish (#c2185b-ish); logo crop around the "SL" circle. |
| `02-menu-photo.jpg` | `menu`, usable | name **Annapurna Tiffins**; category `home_kitchen` (or `cloud_kitchen`); area Koramangala; phone and/or whatsapp `+919999904567`; cut-off "Order by 9 pm for next-day lunch"; items (8): Veg Thali ₹180, Rajma Chawal ₹140, Curd Rice ₹90, Paneer Butter Masala + 3 Roti ₹220 (category Meals); Poha ₹60, Masala Dosa ₹110, Samosa (2 pcs) ₹40 (Snacks); **Gulab Jamun with price null** ("Ask for price"). |
| `03-product-photo.jpg` | `product_photo`, usable | item **Wild Forest Honey**, ₹475, unit 500 g; category likely `wellness` or null; no contact details; product crop around the jar. |
| `04-visiting-card.jpg` | `visiting_card`, usable | name **Green Leaf Herbals**; tagline "Handmade soaps & herbal hair oils"; area Jayanagar 4th Block, Bengaluru; phone `+919999907890`; instagram `greenleaf.herbals`; category `wellness` (or `crafts_decor`); no priced items; logo crop around "GL". |
| `05-blurry.jpg` | `unreadable` / usable **false** | the menu of 02, heavily blurred: **no items, no prices, no contact details**; a note saying it could not be read. |
| `06-no-business.jpg` | `other` / usable **false** | a drawn landscape, no text: **no items**; a note saying it has no business information. |

The live suite sends each image alone (6 calls) and asserts only the last two rows
(no priced items, notes present). Everything else is checked by eye against this table.
