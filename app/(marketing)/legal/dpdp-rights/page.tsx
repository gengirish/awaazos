import type { Metadata } from "next";
import Link from "next/link";

import { GrievanceContact } from "@/components/legal/GrievanceContact";
import { SupportEmailLink } from "@/components/legal/SupportEmailLink";
import { BRAND_NAME } from "@/lib/brand";
import {
  BUSINESS_NAME,
  GRIEVANCE_ACK_HOURS,
  GRIEVANCE_ANSWER_DAYS,
  GRIEVANCE_OFFICER_TITLE,
} from "@/lib/business-contact";

export const metadata: Metadata = {
  title: `DPDP Rights — ${BRAND_NAME}`,
  description: `How ${BRAND_NAME} supports rights under India’s DPDP Act.`,
};

export default function DpdpRightsPage() {
  return (
    <>
      <h1>DPDP Rights (India)</h1>
      <p>Last updated: 15 December 2026</p>
      <p>
        If you are a data principal under India’s Digital Personal Data Protection (DPDP) framework, you can exercise
        your rights with {BRAND_NAME}.
      </p>

      <h2>Your rights</h2>
      <ul>
        <li>Right to access a summary of your personal data.</li>
        <li>Right to correction and updating of inaccurate data.</li>
        <li>Right to erasure, subject to legal retention obligations.</li>
        <li>
          Right to have a complaint about how we handle your data answered by our {GRIEVANCE_OFFICER_TITLE} (below).
        </li>
      </ul>

      <h2>How to submit a request</h2>
      <ul>
        <li>
          Email our {GRIEVANCE_OFFICER_TITLE} at <SupportEmailLink /> from your registered account email and tell us
          which right you want to exercise.
        </li>
        <li>
          To get a copy of your data yourself, open Settings and tap Download my data, under Account. You get a ZIP
          file with your login details and, for each store you own, its orders, items, bills and settings as
          spreadsheets.
        </li>
        <li>
          To delete your account yourself, open Settings and tap Delete account, under Account. It deletes your login
          at once and, if you are your store&apos;s only owner, the store with all its data and photos, and cancels
          its {BRAND_NAME} plan. You can also ask for erasure by email.
        </li>
      </ul>

      <h2>If you ordered from a store</h2>
      <p>
        The store you ordered from is responsible for the details on your order, so ask that store first to see,
        correct or delete them. If you signed in to the store, you can change your saved details or delete your
        account yourself on its My orders page. If a store doesn&apos;t answer you, email <SupportEmailLink /> and we
        will take it up with the store. More in the{" "}
        <Link href="/legal/privacy#buyers">Privacy Policy, under If you order from a store</Link>.
      </p>

      <h2 id="grievance-officer" className="scroll-mt-20">
        {GRIEVANCE_OFFICER_TITLE}
      </h2>
      <p>
        Questions, requests and complaints about your personal data go to our {GRIEVANCE_OFFICER_TITLE}, who answers
        for {BUSINESS_NAME}:
      </p>
      <GrievanceContact />

      <h2>Processing timelines</h2>
      <p>
        We acknowledge every request and complaint within {GRIEVANCE_ACK_HOURS} hours and answer it within{" "}
        {GRIEVANCE_ANSWER_DAYS} days. Where the law makes us keep some data (tax records, for example) or we need it to
        prevent fraud, we tell you what we kept and why.
      </p>
    </>
  );
}

