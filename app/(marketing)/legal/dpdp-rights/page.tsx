import type { Metadata } from "next";
import Link from "next/link";

import { SupportEmailLink } from "@/components/legal/SupportEmailLink";
import { BRAND_NAME } from "@/lib/brand";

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
        <li>Right to grievance redressal through support channels.</li>
      </ul>

      <h2>How to submit a request</h2>
      <ul>
        <li>
          Email <SupportEmailLink /> from your registered account email and tell us which right you want to exercise.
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

      <h2>Processing timelines</h2>
      <p>
        We aim to acknowledge requests within 72 hours and complete standard requests within 30 days, except where
        legal retention or fraud-prevention obligations apply.
      </p>
    </>
  );
}

