import type { Metadata } from "next";
import Link from "next/link";

import { BUSINESS_NAME, BusinessDetails } from "@/components/legal/BusinessDetails";
import { BRAND_FORMER_NAME, BRAND_NAME } from "@/lib/brand";
import { SUPPORT_EMAIL } from "@/lib/business-contact";

export const metadata: Metadata = {
  title: `Privacy Policy — ${BRAND_NAME}`,
  description: `How ${BRAND_NAME} collects, uses, stores, and protects data.`,
};

export default function PrivacyPage() {
  return (
    <>
      <h1>Privacy Policy</h1>
      <p>Last updated: 2 January 2027</p>
      <p>
        {BRAND_NAME} (formerly {BRAND_FORMER_NAME}) is built and run by {BUSINESS_NAME} (IntelliForge AI), a proprietorship in Hyderabad, India. This
        policy explains how we collect, use, and protect data when you use {BRAND_NAME}, whether you sell with it or buy
        from a store that runs on it.
      </p>

      <h2>Data we collect</h2>
      <h3>Sellers and their staff</h3>
      <ul>
        <li>Account data: name, email, phone number, hashed password, and role.</li>
        <li>
          Business data: store profile and photos, menu or product list, pre-orders, offers, transactions, receipts, and
          settings, including the store&apos;s UPI ID and, if connected, its Razorpay or Cashfree account (keys and
          connection tokens are stored encrypted).
        </li>
        <li>Billing data: your {BRAND_NAME} plan and Razorpay subscription and payment references.</li>
        <li>Answers you give in the owner survey.</li>
        <li>Phone alerts: if you turn them on, a push subscription for that device.</li>
        <li>
          Nominees: if you name someone in Settings to use your data rights if you can&apos;t, their name and their
          email or mobile number. We use them only to check that it&apos;s them when they write to us, and we
          don&apos;t contact them. Tell them you&apos;ve named them.
        </li>
      </ul>
      <h3>Buyers ordering from a store</h3>
      <ul>
        <li>The name, phone number and, for delivery, address you enter at checkout.</li>
        <li>Your email, if you sign in to keep your details and see your orders.</li>
        <li>
          Payment details you give the seller: a UPI reference number and, if you attach one, a payment screenshot.
          The screenshot is kept privately, shown only to the seller&apos;s staff, and deleted once the seller marks
          the order paid, rejects the payment, or cancels the order.
        </li>
        <li>Any rating and comment you leave on an order.</li>
      </ul>
      <h3>Everyone</h3>
      <ul>
        <li>
          Operational data: voice parse logs (the transcript of a voice order and how it was understood, never the
          audio), error logs, and performance metrics. IP addresses are used to limit abuse and are not stored with your orders.
        </li>
        <li>
          Cookies and device storage: only what the service needs to work. Sign-in cookies, and on your device
          only, your cart, recent orders and preferences such as sound. We use no advertising, tracking or analytics
          cookies, so there is nothing to choose.
        </li>
      </ul>
      <p>
        We also keep the business name and public contact details of home businesses we approach about {BRAND_NAME}, and
        anonymous answers to our public seller survey.
      </p>

      <h2>How we use data</h2>
      <ul>
        <li>To run the service: billing, orders, payments, receipts, alerts, and analytics for the seller.</li>
        <li>To send the emails you need: sign-in links, password resets, and billing notices.</li>
        <li>
          To contact sellers about their store: to help, and to ask how {BRAND_NAME} is working for them. We quote a seller
          on our website only after they agree in writing.
        </li>
        <li>To secure accounts and prevent fraud and abuse.</li>
        <li>To improve speech recognition, order understanding, and product reliability.</li>
      </ul>

      <h2 id="consent" className="scroll-mt-20">What sellers agree to</h2>
      <p>
        When you make a seller account, you agree to two things, each with its own tick: our{" "}
        <Link href="/legal/terms">Terms</Link>, and our use of your name and contact details (email, and phone if you give
        one) to run your account and store, bill you and get in touch about them, as this policy describes. We record when you
        agreed and to which versions of the Terms and this policy. Nothing optional is tied to either: we send sellers
        no marketing, and we quote a seller on our website only after they agree in writing. A partner who brings
        sellers to {BRAND_NAME} agrees to the same two things when they open their partner account, which we use to
        run that account and pay them.
      </p>
      <p>
        To be paid, a partner gives us a UPI ID or a bank account and, when the law needs it for tax deducted at source,
        their PAN (and a GSTIN if they are registered for GST). We keep the account number, UPI ID and PAN encrypted, show
        them only in part, and only the person who makes the payment can see them in full, with a record each time. If a
        partner account is archived, we delete the account details; we keep the PAN and GSTIN, with the payments, for
        as long as tax law asks us to keep those records.
      </p>
      <p>
        You can withdraw your agreement as easily as you gave it: delete your account in Settings (Delete account,
        under Account). We then stop using your details, and your account and the stores you alone own are deleted.
        Withdrawing does not undo what was done before it.
      </p>

      <h2 id="buyers" className="scroll-mt-20">If you order from a store</h2>
      <p>
        Each store on {BRAND_NAME} is its own business. When you order from one, that store decides how your details
        are used for your order and is responsible for them: under India&apos;s DPDP Act it is the Data Fiduciary. We
        run the store&apos;s checkout and keep your details for it, as its Data Processor, and use them only to run{" "}
        {BRAND_NAME} for that store (our <Link href="/legal/terms">Terms</Link> bind us to this).
      </p>
      <ul>
        <li>
          <strong>What the store gets, and why:</strong> your name and phone number, and for a delivery your address, so
          it can prepare, hand over or deliver your order, settle the payment, and contact you about the order, for
          example on WhatsApp. A rider the store sends for a delivery sees your name, phone number and address until
          the order is delivered.
        </li>
        <li>
          <strong>Who sees it:</strong> that store&apos;s staff. A store never sees another store&apos;s customers, and
          we never sell your details or use them to advertise to you. How a store uses your details outside{" "}
          {BRAND_NAME} is up to that store.
        </li>
        <li>
          <strong>How long:</strong> your order stays in the store&apos;s records while the store uses {BRAND_NAME}, and
          is deleted with the store. Bills may be kept for up to 7 years for tax.
        </li>
        <li>
          <strong>Your rights:</strong> to see, correct or delete the details on your orders, ask the store you ordered
          from. If you signed in to a store, you can change your saved details or delete your account yourself on that
          store&apos;s My orders page. Deleting your account removes your sign-in and saved details for every store; it
          does not remove orders you have already placed, which stay with each store. If a store doesn&apos;t answer
          you, write to us at the address below and we will take it up with the store.
        </li>
      </ul>

      <h2 id="children" className="scroll-mt-20">Children</h2>
      <p>
        {BRAND_NAME} accounts are for adults: you must be 18 or older to sign up or run a store. We don&apos;t knowingly
        keep the personal data of anyone under 18 in our own accounts, and if we learn that we do, we delete it.
      </p>
      <p>
        Buyers under 18 should have a parent or guardian place the order. Each store decides whom it sells to and is
        responsible for its buyers&apos; details, so a parent or guardian who wants a child&apos;s details removed asks
        the store; if the store doesn&apos;t answer, write to us and we will take it up with the store.
      </p>
      <p>We show no ads and don&apos;t track anyone across other websites or apps, children included.</p>

      <h2>PII and model providers</h2>
      <p>
        Customer phone numbers, names, addresses, and payment references are never sent to AI or speech-to-text
        providers. Speech-to-text receives only the audio and its language; order understanding receives only the
        transcript and the menu. Audio is not stored. For English and Hindi, speech is usually recognised by your
        browser&apos;s own speech service (Google&apos;s, in Chrome), under that browser&apos;s terms.
        Phone alerts carry the bill number, amount, and item count, never the buyer&apos;s name or contact details.
      </p>

      <h2 id="processors" className="scroll-mt-20">Data processors and where they are</h2>
      <p>
        These companies process personal data for us, each only for the job named. The country is where the data is
        stored or handled.
      </p>
      <ul>
        <li>
          Vercel (hosting): United States. The app runs in Washington, D.C., and pages reach you through Vercel&apos;s
          network, which has points worldwide, including Mumbai. Store and product photos are stored in the United
          States; payment screenshots and photos sent to build a store are stored privately in India (Mumbai).
        </li>
        <li>Neon (the database that holds accounts, stores, menus and orders): United States.</li>
        <li>Upstash Redis (rate limits and background jobs): India (Mumbai).</li>
        <li>
          Anthropic (AI that reads voice orders and builds menus and stores; it gets the words spoken and the menu,
          never buyers&apos; details): United States.
        </li>
        <li>Sarvam (speech-to-text; it gets only the audio and its language): India.</li>
        <li>
          Cloudflare Turnstile (a bot check on the page that makes a free sample store; it gets your IP address and
          details of your browser, never what you type): United States, through Cloudflare&apos;s network, which has
          points worldwide, including India.
        </li>
        <li>
          Razorpay ({BRAND_NAME} subscriptions; and, for sellers who connect their own Razorpay account, the buyer&apos;s
          online payment to that seller): India.
        </li>
        <li>
          Cashfree Payments (for sellers who connect their own Cashfree account: the buyer&apos;s online payment to that
          seller, with the buyer&apos;s phone number and the order amount): India.
        </li>
        <li>AgentMail (sending email): United States.</li>
        <li>Zoho Mail (our inbox, {SUPPORT_EMAIL}, including data requests): India.</li>
        <li>
          Browser push services from Google, Apple, and Mozilla (phone alerts, for devices that turn them on): United
          States.
        </li>
      </ul>
      <p>
        Some of these companies are outside India, mostly in the United States. Indian law allows this except to
        countries the Government of India restricts; if it restricts one we use, we will move that data. We add a
        company to this list before it gets any personal data.
      </p>

      <h2>Retention</h2>
      <ul>
        <li>Voice parse logs: up to 90 days.</li>
        <li>Receipts and tax records: up to 7 years for accounting/GST compliance.</li>
        <li>Support access records (when a seller let support look at their store, and each look): 1 year after the access ended.</li>
      </ul>

      <h2>Support access</h2>
      <p>
        In the app, {BRAND_NAME} support cannot see a seller&apos;s store unless the store&apos;s owner turns on Help from support in
        Settings, for 24 hours or 7 days at a time. While it is on, support can read the store&apos;s orders, catalogue,
        pre-orders and settings, but cannot change anything. Support never sees buyers&apos; names, full phone numbers,
        addresses, UPI reference numbers or payment screenshots; it sees only the last 4 digits of a buyer&apos;s phone.
        Every look is recorded and shown to the owner.
      </p>

      <h2 id="breach" className="scroll-mt-20">If there is a data breach</h2>
      <p>
        If someone gets at personal data we hold without permission, or it is lost or changed by mistake, we act at
        once to stop it, and we tell the people affected without delay: what happened, what it may mean for them,
        what we are doing about it, what they can do to protect themselves, and who to contact. We also report it to
        the Data Protection Board of India and to CERT-In, India&apos;s cyber security agency, as the law requires.
      </p>
      <p>
        If it affects a store&apos;s buyers, we tell that store straight away and help it tell its buyers. If you
        have an account with that store, you may hear from us by email on the store&apos;s behalf.
      </p>

      <h2>Your rights</h2>
      <p>
        You can download a copy of your data yourself in Settings (Download my data, under Account), delete your
        account there (Delete account), or request access, correction, export, or deletion of your personal data by
        writing to our Grievance Officer. See <Link href="/legal/dpdp-rights#grievance-officer">DPDP Rights</Link> for
        how, and how fast we answer.
      </p>
      <p>
        You can name a nominee in Settings (Nominee, under Account): someone who can use these rights for you if you
        die or can no longer act for yourself (<Link href="/legal/dpdp-rights#nominate">how it works</Link>). If our
        Grievance Officer&apos;s answer doesn&apos;t settle a complaint, you can take it to the{" "}
        <Link href="/legal/dpdp-rights#board">Data Protection Board of India</Link>.
      </p>
      <p>
        A store owner&apos;s download includes their buyers&apos; names, phone numbers and delivery addresses from the
        store&apos;s orders, because the seller collected them to fill those orders. It never includes passwords,
        payment keys or the private links we send to buyers and riders.
      </p>

      <h2>Contact</h2>
      <p>
        Questions and complaints about your personal data go to our Grievance Officer: details on{" "}
        <Link href="/legal/dpdp-rights#grievance-officer">DPDP Rights</Link>.
      </p>
      <BusinessDetails />
    </>
  );
}
