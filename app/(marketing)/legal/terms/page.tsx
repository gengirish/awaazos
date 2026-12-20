import type { Metadata } from "next";
import Link from "next/link";

import { BUSINESS_NAME, BusinessDetails } from "@/components/legal/BusinessDetails";
import { TRIAL_DAYS } from "@/lib/constants";
import { PLAN_MARKETING } from "@/lib/plan-copy";
import { REFERRED_TRIAL_DAYS } from "@/lib/referral";
import { BRAND_FORMER_NAME, BRAND_NAME } from "@/lib/brand";

export const metadata: Metadata = {
  title: `Terms of Service — ${BRAND_NAME}`,
  description: `Terms governing use of ${BRAND_NAME}.`,
};

const starter = PLAN_MARKETING.STARTER;

export default function TermsPage() {
  return (
    <>
      <h1>Terms of Service</h1>
      <p>Last updated: 17 December 2026</p>

      <h2>Acceptance</h2>
      <p>By using {BRAND_NAME}, you agree to these Terms.</p>

      <h2>Who we are</h2>
      <p>{BRAND_NAME} (formerly {BRAND_FORMER_NAME}) is provided by:</p>
      <BusinessDetails />

      <h2 id="age" className="scroll-mt-20">Account responsibilities</h2>
      <ul>
        <li>You must be 18 or older to create an account or run a store on {BRAND_NAME}.</li>
        <li>You are responsible for all activity under your account.</li>
        <li>You must keep login credentials secure and notify us of unauthorized access.</li>
      </ul>

      <h2>Allowed use</h2>
      <ul>
        <li>Use {BRAND_NAME} only for lawful commercial activities.</li>
        <li>No abuse of API routes, no credential stuffing, no reverse engineering attempts.</li>
      </ul>

      <h2>Billing and subscriptions</h2>
      <ul>
        <li>
          New accounts get a {TRIAL_DAYS}-day free trial ({REFERRED_TRIAL_DAYS} days when another seller referred
          you) with every feature of the {starter.label} plan. No card is needed to start it.
        </li>
        <li>
          After the trial, creating new bills and taking new orders needs a paid subscription: {PLAN_MARKETING.LITE.label}{" "}
          at {PLAN_MARKETING.LITE.price} or {PLAN_MARKETING.LITE.yearlyPrice}, {starter.label} at {starter.price} or{" "}
          {starter.yearlyPrice}, or {PLAN_MARKETING.PRO.label} at {PLAN_MARKETING.PRO.price} or{" "}
          {PLAN_MARKETING.PRO.yearlyPrice}. Without one, your existing bills, reports and settings stay available to view and
          export, and orders already placed can still be completed.
        </li>
        <li>
          Prices exclude GST. GST at 18% is added to every charge and shown before you pay.
        </li>
        <li>
          Subscriptions are billed in advance through Razorpay and renew automatically each month or year until
          cancelled. If you subscribe during the trial, the first charge is made when the trial ends.
        </li>
        <li>
          You can cancel anytime from Billing settings. Your plan stays active until the end of the period you have
          paid for and does not renew.
        </li>
        <li>
          If a renewal payment fails, Razorpay retries it. Your plan stays active for a short grace period, after
          which the paid features stop until payment succeeds.
        </li>
        <li>
          Accounts created before the free trial was introduced keep their free plan and its monthly bill limit.
        </li>
      </ul>

      <h2>Orders placed with sellers</h2>
      <p>
        Kitchens, shops and other sellers that use {BRAND_NAME} sell to their own customers. Each seller is responsible
        for its products, prices, taxes, delivery, cancellations and refunds. {BRAND_NAME} provides the software only: it
        is not a party to the sale and does not collect, hold or settle buyers’ payments. A buyer pays the seller
        directly: by UPI, through the seller’s own Razorpay or Cashfree account, or in cash on delivery.
      </p>

      <h2>Seller responsibility</h2>
      <p>
        If you sell through {BRAND_NAME}, you alone are responsible for what you sell and how you sell it. That
        includes the safety and quality of your food or products, every licence and registration your business needs
        (for food businesses, FSSAI registration or licence), GST and other taxes, accurate descriptions, photos and
        prices, and delivering what the buyer ordered. {BRAND_NAME} is software only. We are not a seller, a
        marketplace or a payment aggregator, and we are not a party to the sale between you and your buyer.
      </p>

      <h2 id="buyers-data">Buyers&apos; personal data</h2>
      <p>
        When buyers order from your store, you decide why and how their details are used. Under India&apos;s Digital
        Personal Data Protection Act, 2023, you are the Data Fiduciary for your buyers&apos; personal data and{" "}
        {BUSINESS_NAME} is your Data Processor. For that data, we:
      </p>
      <ul>
        <li>
          process it only to run {BRAND_NAME} for you: taking, showing, delivering and settling your orders, your
          receipts, and the other tools you use. We never sell it, use it to advertise to your buyers, or show it to
          another store;
        </li>
        <li>
          let only the people who need it to run the service reach it, and keep it confidential. Our support sees your
          store only when you turn on Help from support, and then never your buyers&apos; full details, as the{" "}
          <Link href="/legal/privacy">Privacy Policy</Link> describes;
        </li>
        <li>
          protect it with reasonable security safeguards, and use only the service providers listed in the Privacy
          Policy to process it;
        </li>
        <li>
          tell you without undue delay if a breach affects your buyers&apos; data, with what we know, and help you tell
          your buyers and the Data Protection Board of India;
        </li>
        <li>help you answer a buyer who asks to see, correct or delete their details;</li>
        <li>delete it when your store is deleted.</li>
      </ul>
      <p>
        In turn, you use your buyers&apos; details only for their orders and as the law allows, ask for their consent
        before sending them offers or other marketing, get a parent&apos;s or guardian&apos;s consent where the law
        requires it before you take a child&apos;s details, answer their requests about their data, and keep safe any
        download of your store&apos;s data, which includes your buyers&apos; names, phone numbers and addresses.
      </p>

      <h2>Service availability</h2>
      <p>
        We target high availability but do not guarantee uninterrupted service. Planned maintenance and third-party
        provider outages may affect availability.
      </p>

      <h2>Limitation of liability</h2>
      <p>
        To the maximum extent permitted by law, {BRAND_NAME} is provided on an “as is” basis and {BUSINESS_NAME} is
        not liable for indirect, incidental, or consequential damages.
      </p>

      <h2>Termination</h2>
      <p>We may suspend or terminate accounts for material violations of these Terms or unlawful activity.</p>

      <h2>Governing law</h2>
      <p>These Terms are governed by the laws of India. Jurisdiction: Hyderabad, Telangana.</p>
    </>
  );
}

