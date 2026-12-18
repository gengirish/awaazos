import type { Metadata } from "next";
import Link from "next/link";

import { NomineeForm } from "@/components/settings/NomineeForm";
import { SettingsCard, SettingsPageHeader } from "@/components/settings/SettingsChrome";
import { BRAND_NAME } from "@/lib/brand";
import { GRIEVANCE_OFFICER_TITLE } from "@/lib/business-contact";
import { MAX_NOMINEES } from "@/lib/data-nominee";
import { loadNominees } from "@/lib/data-nominee-server";

import { requireSettingsContext } from "../_context";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: `Nominee · Settings · ${BRAND_NAME}` };

/**
 * Settings → Account → Nominee (DPDP s. 14): any staff member names, for their own login, the
 * people who may use their data rights if they die or can't act. Rules in lib/data-nominee.ts.
 */
export default async function NomineeSettingsPage() {
  const { user } = await requireSettingsContext();
  const nominees = await loadNominees(user.id);

  return (
    <>
      <SettingsPageHeader
        title="Nominee"
        description="Someone you trust who can use your data rights if you die or can no longer act for yourself."
      />
      <div className="space-y-4">
        <SettingsCard
          title="Who you name"
          description={`Up to ${MAX_NOMINEES} people. We don't contact them: tell them you've named them.`}
        >
          <NomineeForm initial={nominees} ownEmail={user.email ?? ""} />
        </SettingsCard>

        <SettingsCard title="What a nominee can do">
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>Get a copy of your data, as Download my data gives it.</li>
            <li>Have it corrected.</li>
            <li>
              Have your account deleted, and with it any store you are the only owner of, as Delete account does.
            </li>
            <li>Complain to our {GRIEVANCE_OFFICER_TITLE} about how we handle your data.</li>
          </ul>
          <p className="mt-3 text-sm font-medium text-foreground">What a nominee can&apos;t do</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
            <li>Sign in as you, run your store, or take its orders or money.</li>
          </ul>
          <p className="mt-3 text-sm text-muted-foreground">
            To act for you, they write to our {GRIEVANCE_OFFICER_TITLE} from the email or number saved here, with
            proof: a death certificate, or a doctor&apos;s or court&apos;s papers. More on{" "}
            <Link href="/legal/dpdp-rights#nominate" className="font-medium text-primary underline-offset-4 hover:underline">
              DPDP Rights
            </Link>
            .
          </p>
        </SettingsCard>
      </div>
    </>
  );
}
