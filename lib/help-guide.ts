import type { StaffRole } from "@prisma/client";

import { appNavItemsForRole, appTabBarForRole, type AppNavId } from "@/lib/app-nav";
import { TRIAL_DAYS } from "@/lib/constants";
import { PUBLIC_RATING_MIN } from "@/lib/order-feedback";
import { REFERRAL_REWARD_CAP_PER_YEAR, REFERRED_TRIAL_DAYS, rewardMonthsFor } from "@/lib/referral";
import { fillVocabulary, vocabularyForKind, type StoreKind, type StoreVocabulary } from "@/lib/store-vocabulary";
import { BRAND_NAME } from "@/lib/brand";

/**
 * Content of the in-app Help page (`/help`): what each screen is for and where
 * to go for a given job. Pure and client-safe, like lib/app-nav.ts, and built
 * on that list — a screen a role can't see in the navigation is never
 * mentioned to it here.
 *
 * Wording rule: name buttons exactly as the screen shows them ("Collect
 * payment", "Prep sheet"), so a vendor can match the words to what they see.
 *
 * Words that depend on what the store sells are `{token}`s (lib/store-vocabulary.ts:
 * `{items}`, `{catalogueTitle}`, `{prepSheet}`, …), plus two of this file's own:
 * `{lower:<word>}` (that word in lower case, "menu orders") and `{homeSellers}`.
 * Read the guide through `helpScreenSummary`, `orderJourneyFor`, `helpGroupsFor`
 * and `helpTopicsForRole`, which fill them in; the raw constants still hold tokens.
 */

/** Fill the guide's tokens for one kind of store. */
export function fillHelpText(text: string, vocab: StoreVocabulary): string {
  const local = text
    .replace(/\{lower:(\w+)\}/g, (whole, key: string) => {
      const filled = fillVocabulary(`{${key}}`, vocab);
      return filled.startsWith("{") ? whole : filled.toLowerCase();
    })
    .replace(/\{homeSellers\}/g, vocab.kind === "food" ? "home kitchens" : "home sellers");
  return fillVocabulary(local, vocab);
}

/** One line per destination, in the seller's own words. Holds tokens: read it with `helpScreenSummary`. */
export const HELP_SCREEN_SUMMARY: Record<AppNavId, string> = {
  orders: "Every online order, from your {catalogue} and from your pre-orders: confirm them, check payments and mark them delivered.",
  drops: "Pre-order batches with a cut-off. Create and edit pre-orders here; their orders come in on the Orders screen.",
  sell: "The counter. Ring up a sale by tapping or by voice, and take payment.",
  menu: "Your {items}: names, prices, photos and what is available today.",
  store: "Your store at a glance: open or hidden, what buyers can order now, ways to bring buyers in, and what is left to make it look like yours.",
  transactions: "Every bill you have made. Search, resend a receipt, or export.",
  analytics: "Sales totals, best-selling {items} and busy hours.",
  settings: "Your online store, payments, receipts, alerts and plan, and how to contact support.",
  help: "This guide.",
};

/**
 * "An online order, start to finish": the whole life of one storefront order
 * as the Help page tells it, in order. Every role sees it (the Orders screen
 * is everyone's); button names are quoted exactly as the screens show them.
 */
export type OrderJourneyStep = {
  id: string;
  /** Who does this step. */
  who: "Customer" | "You" | "Rider";
  title: string;
  text: string;
  /** When the step only applies to some orders. */
  when?: string;
};

export const ORDER_JOURNEY: readonly OrderJourneyStep[] = [
  {
    id: "place",
    who: "Customer",
    title: "Places the order",
    text: "On your store page they pick {items}, choose delivery or pickup, and pay by UPI now or on delivery. Your phone gets an alert and the order appears on Orders under To accept.",
  },
  {
    id: "pay",
    who: "Customer",
    title: "Pays and tells you it's done",
    when: "UPI orders",
    text: "They pay from their UPI app, then send you a screenshot of the payment, or tell you it's done without one. The order card asks if the money reached your UPI app: check it, then tap Yes, received, or Not received if it isn't there. Open the screenshot from the card if they sent one. Their tap never marks the order paid by itself.",
  },
  {
    id: "confirm",
    who: "You",
    title: "Accept the order",
    text: "Tap Accept order so the customer knows you have it. It moves to {toMakeTab} and their order page says Confirmed. A paid order is accepted for you: Yes, received does both.",
  },
  {
    id: "ready",
    who: "You",
    title: "Mark it ready",
    when: "Pickups",
    text: "Once it is packed, tap Mark ready. It moves to To hand over and the customer's order page says Ready for pickup.",
  },
  {
    id: "send",
    who: "You",
    title: "Hand it to your rider",
    when: "Deliveries",
    text: "Tap Send to and your rider's name (save riders in Settings, Online orders). WhatsApp opens to the rider with the name, phone, address, items and cash to collect, and the order is marked Out for delivery and moves to To hand over, under On the way: the customer's page says On the way. Using Porter or Rapido? Tap Copy for rider and paste it there, then Mark out for delivery.",
  },
  {
    id: "door",
    who: "Rider",
    title: "Delivers and taps Delivered",
    when: "Deliveries",
    text: "At the door the rider collects any cash due, then opens the link at the end of their message and taps Delivered. Your Orders screen updates by itself.",
  },
  {
    id: "received",
    who: "Customer",
    title: "Can tap I've received my order",
    when: "Deliveries",
    text: "If it is already paid, the order is finished for you. If it is pay on delivery, the card says Customer got it so you can make sure the cash reached you.",
  },
  {
    id: "finish",
    who: "You",
    title: "Finish the order",
    text: "If nobody tapped Delivered, tap Mark delivered or Mark picked up yourself, and the order moves to Done. For a pay-on-delivery order the button says Mark delivered · and the amount collected, and marks it paid. Tapped it by mistake? Use Undo, or Undo delivered under Fix status in the order's ⋯ menu.",
  },
];

export type HelpGroupId = "counter" | "orders" | "drops" | "menu" | "records" | "setup";

export const HELP_GROUPS: readonly { id: HelpGroupId; title: string }[] = [
  { id: "counter", title: "Selling at the counter" },
  { id: "orders", title: "Online orders" },
  { id: "drops", title: "Pre-orders" },
  { id: "menu", title: "{catalogueTitle}" },
  { id: "records", title: "Bills and reports" },
  { id: "setup", title: "Store setup" },
];

export type HelpTopic = {
  id: string;
  group: HelpGroupId;
  /** The job, phrased as the vendor would say it. */
  title: string;
  /** What to do once there. One or two short sentences. */
  steps: string;
  /** The destination this lives under; decides who sees the topic. */
  nav: AppNavId;
  /** Where the link goes. Defaults to the destination itself. */
  href?: string;
  /** Steps after the destination, e.g. `["Payments"]` under Settings. */
  trail?: readonly string[];
  /** Only an OWNER can change this; other staff can look. */
  ownerOnly?: boolean;
  /** Extra words people search by that the title and steps don't contain. */
  keywords?: string;
};

export const HELP_TOPICS: readonly HelpTopic[] = [
  {
    id: "ring-up-sale",
    group: "counter",
    title: "Ring up a sale",
    steps: "Tap {items} under Quick add, or tap the mic and say the order. Check the cart, then tap Collect payment.",
    nav: "sell",
    keywords: "pos bill voice speak cart checkout upi qr cash",
  },
  {
    id: "send-receipt",
    group: "counter",
    title: "Send the receipt to a customer",
    steps: "After the sale, tap Send on WhatsApp. It opens your own WhatsApp with the bill ready to send.",
    nav: "sell",
    keywords: "bill message share",
  },
  {
    id: "sell-offline",
    group: "counter",
    title: "Sell when the internet is down",
    steps: "Keep selling as usual. Each sale is saved on this phone as Offline #1, #2… and is sent by itself once you are back online.",
    nav: "sell",
    keywords: "no network wifi sync unsynced",
  },
  {
    id: "see-orders",
    group: "orders",
    title: "See new online orders",
    steps: "Every online order is listed here, newest first, whether it came from your everyday {catalogue} or from a pre-order. If you take both, the picker at the top narrows the list to {lower:catalogueOrders} or to one pre-order. While the list shows both, each order says where it came from on its first line: purple for a pre-order (with its name), blue for {lower:catalogueOrders}, with a stripe of the same colour down its side. The tabs say what you do next: To accept, {toMakeTab}, To hand over, Done. Each open order shows how far it has got (Accepted, Ready or On the way, then Picked up or Delivered). Each order has one big button for its next step; anything else, like Cancel order, is in its ⋯ menu. Customers can cancel an order themselves until you accept it. It moves to Done with their reason. Once you accept it, they can ask you to cancel: the order shows under To accept as Customer asks to cancel, with their reason, and you answer Cancel order or Keep order. When you cancel, you can pick a reason, like Sold out; the customer sees it on their order page. Tap an {item} in an order to see its photo big, so you send the right one when several share a name. With Razorpay or Cashfree connected, an order paid online reaches you already accepted, under {toMakeTab}. One not paid yet waits at the end of To accept, under Waiting for online payment, with nothing for you to do; it is not in the count.",
    nav: "orders",
    keywords: "storefront board incoming razorpay paid online new preparing ready done tabs stage accept",
  },
  {
    id: "check-payment",
    group: "orders",
    title: "Confirm that a customer has paid",
    steps: "When a customer says they have paid, the card asks if the money reached your UPI app. Check it, then tap Yes, received. If the money has not arrived, tap Not received.",
    nav: "orders",
    keywords: "upi utr reference claim paid verify",
  },
  {
    id: "deliver-order",
    group: "orders",
    title: "Mark an order as delivered",
    steps: "Tap Mark delivered (or Mark picked up) on the order in To hand over. To finish several at once, select them and use the bar that appears under the list. Your rider can also tap Delivered on the link in their message, and a customer can tap I've received my order: a paid order is then finished for you, and an unpaid one shows Customer got it so you can collect the payment.",
    nav: "orders",
    keywords: "complete done pickup bulk cash on delivery collected rider link received customer got it",
  },
  {
    id: "fix-order-status",
    group: "orders",
    title: "Fix a mistake on an order",
    steps: "Open the order's ⋯ menu and look under Fix status. Undo ready (or Undo out for delivery) moves it back to {toMakeTab}, Undo delivered (or Undo picked up) back to To hand over, and Undo paid takes back a Mark paid you tapped by mistake. A cancelled order has Reopen order: it comes back as accepted, still paid if it was, as long as its items have not sold out since. An order the customer cancelled themselves can't be reopened. Each one asks before it changes anything. An order paid online through Razorpay or Cashfree can't be marked not paid or reopened.",
    nav: "orders",
    keywords: "undo wrong status change edit mistake reopen uncancel unpaid not paid undo delivered not ready",
  },
  {
    id: "refund-cancelled-order",
    group: "orders",
    title: "Refund an order paid online",
    steps: "Cancelling an order paid through Razorpay or Cashfree refunds it from your balance there. If the refund fails, for example because your balance is too low, you can cancel anyway and refund later: the order says Refund from Razorpay (or Cashfree) and shows Not refunded yet. Once there is enough balance, open the order in Done and tap Refund. If you already refunded it on your Razorpay or Cashfree dashboard, Refund finds that refund and doesn't pay again. Only a manager or the owner can refund.",
    nav: "orders",
    keywords: "refund money back cancelled paid online razorpay cashfree balance too low not refunded refund failed",
  },
  {
    id: "rider-handoff",
    group: "orders",
    title: "Send a delivery to Porter, Rapido or your rider",
    steps: "Tap Copy for rider on a delivery order and paste it into the booking app. It has the name, phone, address, items and any cash to collect. The pre-order's {prepSheet} has the same button. If you saved your own riders in Settings, tap Send to and the rider's name: WhatsApp opens to them with the order filled in, and the order is marked Out for delivery. Your customer's order page then says On the way. No saved rider? Tap Mark out for delivery yourself once it leaves. The message ends with a link for the rider: they tap Delivered on it at the door and your board updates.",
    nav: "orders",
    keywords: "dunzo courier driver address booking cash collect handover whatsapp send out for delivery on the way dispatch",
  },
  {
    id: "share-store",
    group: "orders",
    title: "Share your store on Instagram",
    steps: "With {catalogueOrdersTitle} on, tap Share on the Orders screen: Share store link, Copy link, or Instagram story for a ready-made image of your {catalogue}. Open store shows your store as customers see it.",
    nav: "orders",
    keywords: "post link promote story bio",
  },
  {
    id: "store-views",
    group: "orders",
    title: "See how often your store was opened",
    steps: "Once your store is published, the line above your orders says how many times it was opened in the last 7 days, and how many today. Tap it to see where those visits came from: Instagram, WhatsApp, or a link or QR. Every opening counts, so one person opening it twice counts twice. Your own visits while signed in are not counted.",
    nav: "orders",
    keywords: "visitors visits views traffic opened analytics stats how many people customers saw",
  },
  {
    id: "store-link-qr",
    group: "orders",
    title: "Open, share or print your store link",
    steps: "Tap Store in the middle of the bar. Open live store shows it as buyers see it; Share opens your store's QR picture to share, save or print. Under Bring buyers to your store: Copy Instagram bio link, Instagram story image, Share on WhatsApp, Show QR code and Copy link. A hidden store has Publish store here for the owner.",
    nav: "store",
    keywords: "qr code print poster url address live preview publish hidden",
  },
  {
    id: "new-drop",
    group: "drops",
    title: "Create a pre-order",
    steps: "Tap New pre-order. Give it a name and a note for customers, pick the pickup or delivery time, add the {items} and how many you can make, then set the order cut-off. You can also speak the plan.",
    nav: "drops",
    href: "/drops/new",
    trail: ["New pre-order"],
    keywords: "drop pre-order preorder batch schedule cutoff stock",
  },
  {
    id: "drop-orders",
    group: "drops",
    title: "See the orders for a pre-order",
    steps: "A pre-order's orders are on the Orders screen with all your other orders. Choose the pre-order in the picker at the top to see only its orders. Tapping a pre-order on the Pre-orders screen opens the same list.",
    nav: "orders",
    trail: ["choose the pre-order"],
    keywords: "board drop preorder",
  },
  {
    id: "prep-sheet",
    group: "drops",
    title: "Find out how much {lower:toPrepare}",
    steps: "Choose the pre-order on the Orders screen, tap More actions, then {prepSheet}. It adds up every {item} across the pre-order's orders, ready to print.",
    nav: "orders",
    trail: ["choose the pre-order", "{prepSheet}"],
    keywords: "quantities totals kitchen print cooking packing list prep",
  },
  {
    id: "prep-by-day",
    group: "drops",
    title: "See everything to hand over on one day",
    steps: "On the Orders screen tap More actions, then {prepSheet} for a day, and pick the day. It adds up every {item} from your pre-orders and {lower:catalogueOrders} for that day, then lists who gets each one with their phone and address, a slip per order and the delivery list. Ready to print.",
    nav: "orders",
    href: "/orders/prep",
    trail: ["More actions", "{prepSheet} for a day"],
    keywords: "day date dispatch bake list totals who gets what customers addresses packing slips print",
  },
  {
    id: "download-orders",
    group: "drops",
    title: "Download orders for Excel",
    steps: "Open {prepSheet} for a day from More actions on the Orders screen, then tap This day's orders, or pick From and To and tap Download these days. You get a row for each {item} in each order, with the customer's name, area and the last 4 digits of their phone. Owners and managers only.",
    nav: "orders",
    href: "/orders/prep",
    trail: ["More actions", "{prepSheet} for a day", "Download for Excel"],
    keywords: "export csv excel google sheets spreadsheet download orders file",
  },
  {
    id: "share-drop",
    group: "drops",
    title: "Share a pre-order on Instagram",
    steps: "Choose the pre-order on the Orders screen, tap Share, then Instagram story for a ready-made story image, or Share this pre-order to send its link.",
    nav: "orders",
    trail: ["choose the pre-order", "Share", "Instagram story"],
    keywords: "post link promote drop",
  },
  {
    id: "edit-menu",
    group: "menu",
    title: "Add a {item} or change a price",
    steps: "Tap Add item for a new {item}, or Edit on a {item} to change its name, price, photos, description and category. An {item} can have up to 6 photos: the first is the cover, and buyers swipe through the rest when they open it. A {item} sold in sizes or colours can show a photo for each colour: under each colour, tap the photo buyers should see when they pick it. Highlights (like Serves or Fabric) and Details add more for buyers who open it; a food store can also mark each item veg, non-veg or egg.",
    nav: "menu",
    keywords: "item rate cost picture image dish product pack size colour color unit description",
  },
  {
    id: "voice-menu",
    group: "menu",
    title: "Add many {items} by speaking",
    steps: "Open More options at the bottom of the {catalogueTitle} screen, tap Add {items} by voice, and say each {item} with its price. Check the list it shows before you save.",
    nav: "menu",
    keywords: "voice mic bulk list",
  },
  {
    id: "sold-out",
    group: "menu",
    title: "Mark a {item} as sold out",
    steps: "Tap Selling on the {item} so it reads Sold out. It stays off Sell and your online store until you switch it back.",
    nav: "menu",
    keywords: "unavailable hide out of stock availability",
  },
  {
    id: "delete-item",
    group: "menu",
    title: "Delete a {item}",
    steps: "Tap Edit on the {item}, then Delete {item} at the bottom and confirm. It goes from your {catalogue}, Sell and your online store for good; past bills keep it. A {item} in a pre-order that is still open has to come out of that pre-order first. An owner or manager can delete. To hide a {item} for a while, mark it sold out instead.",
    nav: "menu",
    keywords: "delete remove test item get rid clean up trash",
  },
  {
    id: "rename-category",
    group: "menu",
    title: "Rename a category",
    steps: "On the {catalogueTitle} screen, tap the pencil next to the category's name (with one category, tap it under Categories), type the new name and tap Rename. Every {item} in it moves to the new name. Type a name you already use to merge the two. An owner or manager can rename.",
    nav: "menu",
    keywords: "category section heading group rename edit name merge",
  },
  {
    id: "track-stock",
    group: "menu",
    title: "Keep count of how many you have",
    steps: "Tap Edit on a {item}, switch on Track stock and enter how many are in stock now. Each sale takes one off, and your online store stops taking orders at 0. Use − and + on the {item} when stock comes in or gets damaged, or Set count after a recount. An owner or manager can also tap Received stock to add a delivery in one go and note what each piece cost. Count everything you have, including any packed for orders not handed over yet: those orders are taken off for you.",
    nav: "menu",
    keywords: "stock inventory quantity count oversell low stock left warn",
  },
  {
    id: "item-link",
    group: "menu",
    title: "Share a link to one {item}",
    steps: "Once your store is published, each {item} shown online has Copy link for Instagram on the {catalogueTitle} screen. Paste it in a post, story or bio: it opens your store with that {item}'s photo, price and Add button. The WhatsApp button next to it sends the same link from your own WhatsApp.",
    nav: "menu",
    keywords: "share link instagram whatsapp product post story bio",
  },
  {
    id: "find-item",
    group: "menu",
    title: "Find a {item} on a long {catalogue}",
    steps: "The {catalogueTitle} screen shows your {items} under their categories, in A to Z order, as buyers see them. Once you use two categories or more, tap one under Category to see only those {items}; you can still move them up or down there. Once you have 6 {items}, there is also a search box: type any word of the name, description or category. Choose Sold out to see only what is switched off or has run out, or Low stock for what is running low. Clear the search to move {items} up or down again. To move a {item} to another category, tap Edit and change its category.",
    nav: "menu",
    keywords: "search filter look up sold out category section group",
  },
  {
    id: "find-bill",
    group: "records",
    title: "Find an old bill",
    steps: "Set the From and To dates, and narrow by status or payment method. Tap a bill to see what was on it.",
    nav: "transactions",
    keywords: "history past sale invoice receipt search",
  },
  {
    id: "resend-receipt",
    group: "records",
    title: "Resend a receipt",
    steps: "Tap the bill to open it, then tap Send on WhatsApp or Resend on WhatsApp.",
    nav: "transactions",
    keywords: "bill again copy",
  },
  {
    id: "export-csv",
    group: "records",
    title: "Download your sales as a spreadsheet",
    steps: "Choose the dates and tap Export CSV. The file opens in Excel or Google Sheets.",
    nav: "transactions",
    keywords: "excel accounts accountant download report gst",
  },
  {
    id: "sales-report",
    group: "records",
    title: "See how sales are going",
    steps: "Pick a period to see total sales, your best-selling {items} and your busiest hours.",
    nav: "analytics",
    keywords: "revenue report today week month top items",
  },
  {
    id: "profit",
    group: "records",
    title: "See what you kept",
    steps:
      "Open Profit. \"Money in from orders\" is what buyers paid; \"What you kept\" is that, less the cost of what you sold and your running costs. Tax you collected is shown apart, because it is not yours. Cost of what you sold is counted one way for your store: from the cost price on each {item}, or from the stock you note as expenses. Change it on the same screen.",
    nav: "analytics",
    trail: ["Profit"],
    keywords: "profit loss earned margin income expenses spend cost kept",
  },
  {
    id: "add-expense",
    group: "records",
    title: "Note what you spent",
    steps:
      "On Profit tap Add expense, enter the amount, pick a category and the date, then Save. Turn on Every month for rent or a helper's wage: it counts once each month until you tap Stop repeating.",
    nav: "analytics",
    trail: ["Profit"],
    keywords: "expense packaging gas rent wages ads delivery cost money out repeat monthly",
  },
  {
    id: "drop-money",
    group: "records",
    title: "See what a pre-order kept",
    steps:
      "On Pre-orders, open Money on a past pre-order. It shows what came in, what was spent and what you kept. Add expense there to link what you spent on that pre-order only.",
    nav: "drops",
    href: "/drops",
    keywords: "profit pre-order batch worth it spent kept expense",
  },
  {
    id: "publish-store",
    group: "setup",
    title: "Put your store online and get its link",
    steps: "The last step of setup puts your store online when you tap Publish my store. If you finished without publishing, turn the online store on here. Then tap Copy link and paste it in your Instagram bio.",
    nav: "settings",
    href: "/settings/store",
    trail: ["Online store"],
    ownerOnly: true,
    keywords: "storefront publish url share",
  },
  {
    id: "store-link",
    group: "setup",
    title: "Choose or change your store link",
    steps: "You picked the link (awaazos.in/s/your-name) at sign-up. To change it, edit Store link and save. The old link stops working, so update your Instagram bio and any QR code.",
    nav: "settings",
    href: "/settings/store",
    trail: ["Online store"],
    ownerOnly: true,
    keywords: "url handle slug address rename bio",
  },
  {
    id: "store-look",
    group: "setup",
    title: "Change your store name, tagline, banner, logo or colour",
    steps: "Edit the name and tagline, upload a banner and logo, and pick a store colour. Customers see them at the top of your store; the colour tints its buttons and links. A background pattern repeats a small picture, like a peacock feather, behind your items.",
    nav: "settings",
    href: "/settings/store",
    trail: ["Online store"],
    ownerOnly: true,
    keywords: "photo picture brand rename colour color theme tagline",
  },
  {
    id: "whatsapp-group-link",
    group: "setup",
    title: "Add your WhatsApp group or channel",
    steps: `In WhatsApp, copy your group's invite link (group info → Invite via link) or your channel's link (Share). Paste it under WhatsApp group or channel and save. Customers see a Join button on your store and on every order page, and join it themselves. ${BRAND_NAME} never sends anything to your group: post your announcements there as you do now.`,
    nav: "settings",
    href: "/settings/store",
    trail: ["Online store"],
    ownerOnly: true,
    keywords: "community broadcast announcement customers bulk message invite join updates",
  },
  {
    id: "store-details",
    group: "setup",
    title: "Change what you sell or where you are",
    steps: "Under Store type & location, pick what you sell (or Other, and describe it) and type your area, city and state. Leave one blank to hide it.",
    nav: "settings",
    href: "/settings/store",
    trail: ["Online store"],
    ownerOnly: true,
    keywords: "type category business other city state location address place",
  },
  {
    id: "community-page",
    group: "setup",
    title: "Join your society's community page",
    steps: "When your housing society has a page that lists its {homeSellers}, the invite shows under Community pages. Tap Join to be listed, or Leave later. Customers still order on your own store.",
    nav: "settings",
    href: "/settings/store",
    trail: ["Online store"],
    ownerOnly: true,
    keywords: "society apartment rwa community neighbours directory list",
  },
  {
    id: "menu-orders",
    group: "setup",
    title: "Let customers order from your everyday {catalogue}",
    steps: "Turn on ordering from the {catalogue} and choose pickup, delivery or both, with a delivery fee if you charge one.",
    nav: "settings",
    href: "/settings/orders",
    trail: ["Online orders"],
    ownerOnly: true,
    keywords: "whatsapp pickup delivery fee",
  },
  {
    id: "delivery-areas",
    group: "setup",
    title: "Choose where you deliver",
    steps:
      "Add the localities you deliver to, each with its own fee if you like: 0 for free delivery, or leave it empty for your usual fee. Customers then pick one of them at checkout, and your store page lists them. With no areas, you deliver anywhere at your usual fee.",
    nav: "settings",
    href: "/settings/orders",
    trail: ["Online orders"],
    ownerOnly: true,
    keywords: "delivery area locality radius free delivery fee zone where",
  },
  {
    id: "delivery-riders",
    group: "setup",
    title: "Save your delivery riders",
    steps: "Add each person who delivers for you with their WhatsApp number, up to 5. Delivery orders then get a Send to button for each of them.",
    nav: "settings",
    href: "/settings/orders",
    trail: ["Online orders"],
    ownerOnly: true,
    keywords: "rider delivery boy driver whatsapp phone staff",
  },
  {
    id: "offers",
    group: "setup",
    title: "Give a discount on bigger orders",
    steps:
      "Create an offer with a minimum quantity and a percentage off. A minimum of 1 makes it a sale: your store shows each item's old price struck out next to the sale price. For \"₹999 or more, get 10% off\", fill in Minimum order value; it is counted at sale prices, and with a minimum quantity too the order needs both. Tag items on the {catalogueTitle} page to choose which ones count. The discount is applied for you in your online store, in pre-orders and at the counter. To give something away instead, pick A free item: once an order has enough items, the item you chose is added to it at no charge (online orders only).",
    nav: "settings",
    href: "/settings/offers",
    trail: ["Offers"],
    keywords: "discount plan combo bundle weekly percent off tag free gift item",
  },
  {
    id: "payment-setup",
    group: "setup",
    title: "Set your UPI ID and how customers pay",
    steps:
      "Enter the UPI ID that money should go to, and if you like, upload the QR picture from your UPI app as a backup for customers. You can also allow pay on delivery, or tap Connect Razorpay (or Connect Cashfree) to take card and netbanking payments into your own account. A store uses one of the two. With Razorpay, add your store's web address under My Account → Additional Business Website/App, or Razorpay declines the payments.",
    nav: "settings",
    href: "/settings/payments",
    trail: ["Payments"],
    ownerOnly: true,
    keywords: "gpay phonepe paytm cod cash card razorpay",
  },
  {
    id: "receipt-setup",
    group: "setup",
    title: "Change what your bills show",
    steps: "Set the footer line and GSTIN, choose your printer paper width, and turn automatic printing on or off.",
    nav: "settings",
    href: "/settings/receipts",
    trail: ["Receipts"],
    ownerOnly: true,
    keywords: "gst print printer thermal 58mm 80mm a4",
  },
  {
    id: "order-alerts",
    group: "setup",
    title: "Get an alert on this phone for new orders",
    steps:
      `Turn alerts on for this device. On an iPhone, add ${BRAND_NAME} to your Home Screen first. Turn on Voice alert to hear new orders spoken aloud while ${BRAND_NAME} is open.`,
    nav: "settings",
    href: "/settings/notifications",
    trail: ["Notifications"],
    keywords: "notification push sound locked voice speak announce",
  },
  {
    id: "ask-by-voice",
    group: "orders",
    title: "Ask or change things by voice",
    steps:
      "Tap the round mic button at the bottom right and ask, for example, How many orders today, or say Open Orders. You can tap a question instead of speaking. Turn off Read answers aloud there if others can hear. You can also say what changed: Order 42 is ready, Order 42 paid, or that an item is sold out or how many are left. An owner or manager can also say Spent 500 on gas, Bought 20 sarees at 450 each, Samosa price 25, 10 percent off everything today, or Stop the weekly plan offer. It shows what it will change, and saves only when you tap yes. Cancelling and refunds stay on their own screens.",
    nav: "orders",
    keywords: "voice mic speak command hands free sales pending collect aaj kitne order hindi kannada ready paid delivered sold out stock expense kharcha price bought purchase offer discount",
  },
  {
    id: "hands-free",
    group: "orders",
    title: "Hear orders read aloud while you work",
    steps:
      "Open Orders, tap To make or To pack, then Hands-free. It reads each order, the soonest first. Say Next, Back, Repeat or Total, or Ready and then Yes to mark a pickup order ready. Say Undo to take that back and Stop to stop listening. Every word has a button too. Say the words in English, or in Hindi if that is your voice language. Your browser keeps listening while it is on, so stop it when you finish. Accepting, payments, deliveries and cancelling stay on the Orders screen.",
    nav: "orders",
    keywords: "hands free kitchen cooking packing voice read aloud speak listen next ready mic",
  },
  {
    id: "voice-language",
    group: "setup",
    title: "Change the language of the mic",
    steps: "Choose the language you and your staff speak to the mic.",
    nav: "settings",
    href: "/settings/voice",
    trail: ["Counter & voice"],
    ownerOnly: true,
    keywords: "hindi english kannada voice speech",
  },
  {
    id: "plan",
    group: "setup",
    title: "See your plan or subscribe",
    steps: "Shows the plan you are on, how much of it you have used, and how to subscribe when your trial ends.",
    nav: "settings",
    href: "/settings/billing",
    trail: ["Plan & billing"],
    keywords: "trial upgrade pay subscription locked price",
  },
  {
    id: "customer-feedback",
    group: "setup",
    title: "See what customers said",
    steps: `Customers can rate an order on their order page once you mark it delivered or picked up. The rating and any comment show on the order card too, and stay listed here. Your store page shows only your average, once you have ${PUBLIC_RATING_MIN} ratings. Comments stay with you.`,
    nav: "settings",
    href: "/settings/feedback",
    trail: ["Customer feedback"],
    keywords: "rating ratings review stars feedback comment complaint customer",
  },
  {
    id: "refer-seller",
    group: "setup",
    title: "Invite another seller and earn free months",
    steps: `Copy your link, or tap Share on WhatsApp or Instagram story. A store that signs up with it gets ${REFERRED_TRIAL_DAYS} days free instead of ${TRIAL_DAYS}. When it pays for its first subscription you get ${rewardMonthsFor("monthly")} free month (${rewardMonthsFor("yearly")} if it pays yearly), up to ${REFERRAL_REWARD_CAP_PER_YEAR} a year. If you have a subscription, the free month is refunded from your next charge.`,
    nav: "settings",
    href: "/settings/refer",
    trail: ["Refer a seller"],
    ownerOnly: true,
    keywords: "referral refer invite friend link reward free month trial share",
  },
  {
    id: "owner-survey",
    group: "setup",
    title: "Tell us what slows your store down",
    steps:
      "Pick what is hard about running your store and which part hurts most. It takes about a minute, and you can change your answers later. We use them to decide what to build next, and we may use them to offer your store a price that fits.",
    nav: "settings",
    href: "/settings/survey",
    trail: ["Tell us what's hard"],
    ownerOnly: true,
    keywords: "survey feedback problem request feature suggestion price",
  },
  {
    id: "support-access",
    group: "setup",
    title: "Let support look at your store",
    steps:
      "When you ask our support team for help, tap Turn on for 24 hours (or 7 days). Support can then see your orders, {catalogue}, pre-orders and settings, but can't change anything, and never sees your buyers' names, full phone numbers or addresses. It turns off by itself when the time is up, or tap Turn off now. Every time support looks, it is listed on the same page.",
    nav: "settings",
    href: "/settings/support",
    trail: ["Help from support"],
    ownerOnly: true,
    keywords: "support help access look see store problem admin team",
  },
  {
    id: "delete-account",
    group: "setup",
    title: "Delete your account",
    steps:
      "Tap Delete account at the bottom of Settings, under Account, and type what it asks to confirm. If you are your store's only owner, the store goes too, with its {catalogue}, orders, bills and photos, and its plan is cancelled. This can't be undone, so tap Download my data first.",
    nav: "settings",
    href: "/settings",
    trail: ["Account"],
    keywords: "delete remove close erase account store data privacy dpdp leave quit",
  },
  {
    id: "download-my-data",
    group: "setup",
    title: "Download a copy of your data",
    steps:
      "Tap Download my data at the bottom of Settings, under Account. You get a ZIP file: for each store you own, its orders (with your buyers' names, phones and addresses), {catalogue}, pre-orders, bills, expenses and settings, as spreadsheets that open in Excel or Google Sheets. README.txt inside explains each file. Keep it safe: it has your buyers' details.",
    nav: "settings",
    href: "/settings",
    trail: ["Account"],
    keywords: "download export copy backup data spreadsheet excel csv zip orders bills privacy dpdp",
  },
  {
    id: "data-nominee",
    group: "setup",
    title: "Name someone to act for you if you can't",
    steps:
      "Tap Nominee at the bottom of Settings, under Account, and enter up to 3 people's names with their email or mobile number, then tap Save. If you die or can no longer act for yourself, they can write to us for a copy of your data, to correct it or to delete your account. They can't sign in as you or run your store. We don't contact them, so tell them.",
    nav: "settings",
    href: "/settings",
    trail: ["Account"],
    keywords: "nominee nominate death family trust heir data rights privacy dpdp",
  },
];

export type ResolvedHelpTopic = HelpTopic & {
  href: string;
  /** Destination label, then the trail: `["Settings", "Payments"]`. */
  path: string[];
  /** On a phone the destination sits behind the "More" tab. */
  behindMore: boolean;
  /** This viewer can look but not change it. */
  ownerLocked: boolean;
};

/** What a destination is for, in this store's words. */
export function helpScreenSummary(id: AppNavId, kind: StoreKind = "food"): string {
  return fillHelpText(HELP_SCREEN_SUMMARY[id], vocabularyForKind(kind));
}

/** `ORDER_JOURNEY` in this store's words. */
export function orderJourneyFor(kind: StoreKind = "food"): OrderJourneyStep[] {
  const vocab = vocabularyForKind(kind);
  return ORDER_JOURNEY.map((step) => ({ ...step, title: fillHelpText(step.title, vocab), text: fillHelpText(step.text, vocab) }));
}

/** `HELP_GROUPS` in this store's words ("Menu" / "Products"). */
export function helpGroupsFor(kind: StoreKind = "food"): { id: HelpGroupId; title: string }[] {
  const vocab = vocabularyForKind(kind);
  return HELP_GROUPS.map((group) => ({ ...group, title: fillHelpText(group.title, vocab) }));
}

/** The topics a staff member of this role can act on or look at, in display order and in this store's words. */
export function helpTopicsForRole(role: StaffRole, storePublished = false, kind: StoreKind = "food"): ResolvedHelpTopic[] {
  const vocab = vocabularyForKind(kind);
  const items = appNavItemsForRole(role, kind);
  const moreIds = new Set(appTabBarForRole(role, storePublished, kind).more.map((item) => item.id));
  return HELP_TOPICS.flatMap((topic) => {
    const item = items.find((i) => i.id === topic.nav);
    if (!item) return [];
    const trail = (topic.trail ?? []).map((step) => fillHelpText(step, vocab));
    return [
      {
        ...topic,
        title: fillHelpText(topic.title, vocab),
        steps: fillHelpText(topic.steps, vocab),
        trail,
        href: topic.href ?? item.href,
        path: [item.label, ...trail],
        behindMore: moreIds.has(topic.nav),
        ownerLocked: Boolean(topic.ownerOnly) && role !== "OWNER",
      },
    ];
  });
}

/**
 * Case-insensitive search: every word typed must appear somewhere in the
 * topic's title, steps, path or keywords. An empty query matches everything.
 */
export function matchesHelpQuery(topic: ResolvedHelpTopic, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [topic.title, topic.steps, topic.path.join(" "), topic.keywords ?? ""].join(" ").toLowerCase();
  return words.every((word) => haystack.includes(word));
}
