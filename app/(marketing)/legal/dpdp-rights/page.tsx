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
import { MAX_NOMINEES } from "@/lib/data-nominee";

export const metadata: Metadata = {
  title: `DPDP Rights — ${BRAND_NAME}`,
  description: `How ${BRAND_NAME} supports rights under India’s DPDP Act.`,
};

export default function DpdpRightsPage() {
  return (
    <>
      <h1>DPDP Rights (India)</h1>
      <p>Last updated: 18 December 2026</p>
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
        <li>
          Right to name a nominee: someone who can use these rights for you if you die or can no longer act for
          yourself (<a href="#nominate">below</a>).
        </li>
        <li>
          Right to take a complaint to the Data Protection Board of India once our {GRIEVANCE_OFFICER_TITLE} has
          answered it (<a href="#board">below</a>).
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

      <h2 id="nominate" className="scroll-mt-20">
        Name a nominee
      </h2>
      <p>
        You can name up to {MAX_NOMINEES} people who can use your rights for you if you die or can no longer act for
        yourself. Open Settings and tap Nominee, under Account, and enter each person&apos;s name and their email or
        mobile number. You can change or remove them there at any time. We don&apos;t contact them, so tell them
        you&apos;ve named them. If you have no store to open Settings for, email our {GRIEVANCE_OFFICER_TITLE} instead.
      </p>
      <p>
        To act for you, your nominee writes to our {GRIEVANCE_OFFICER_TITLE} from the email or number you saved, with
        proof: a death certificate, or a doctor&apos;s or court&apos;s papers showing you can&apos;t act. We check them
        against what you saved and answer in the times below. A nominee can get a copy of your data, have it
        corrected, have your account deleted (and with it any store you are the only owner of), and complain on your
        behalf. A nominee can&apos;t sign in as you, run your store, or take its orders or money: those follow the law
        on inheritance, not this one.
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

      <h2 id="board" className="scroll-mt-20">
        Complaining to the Data Protection Board
      </h2>
      <p>
        If our {GRIEVANCE_OFFICER_TITLE}&apos;s answer doesn&apos;t settle your complaint, or we don&apos;t answer it
        within {GRIEVANCE_ANSWER_DAYS} days, you can complain to the Data Protection Board of India, which the DPDP Act
        sets up. The Act asks you to bring the complaint to us first, so write to our {GRIEVANCE_OFFICER_TITLE} before
        you go to the Board. The Board takes complaints online.
      </p>
    </>
  );
}

