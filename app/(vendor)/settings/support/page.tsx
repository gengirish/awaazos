import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { SettingsCard, SettingsPageHeader } from "@/components/settings/SettingsChrome";
import { SupportAccessClient } from "@/components/settings/SupportAccessClient";
import { settingsSection } from "@/components/settings/sections";
import { formatIstDateTime } from "@/lib/datetime";
import { fillVocabulary } from "@/lib/store-vocabulary";
import { supportViewLabel } from "@/lib/support-access";
import { loadSupportAccess } from "@/lib/support-access-server";

import { requireSettingsContext } from "../_context";
import { BRAND_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: `Help from support · Settings · ${BRAND_NAME}` };

/**
 * Settings → Help from support (OWNER of a real store). Lets platform support
 * look at the store, read-only, for 24 hours or 7 days. Rules in the header of
 * lib/support-access.ts; plan in docs/SUPPORT_VIEW_PLAN.md.
 */
export default async function SupportAccessSettingsPage() {
  const { vendor, isOwner, vocab } = await requireSettingsContext();
  // Other staff and demo stores don't see this section; send them to the overview.
  if (!isOwner || vendor.isDemo) redirect("/settings");

  const section = settingsSection("support");
  const { grant, views } = await loadSupportAccess(vendor.id);

  return (
    <>
      <SettingsPageHeader title={section.title} description={fillVocabulary(section.description, vocab)} />
      <div className="space-y-4">
        <SettingsCard
          title="Support access"
          description={`If you ask ${BRAND_NAME} support for help, turn this on so they can see what you see. It turns itself off when the time is up, and you can turn it off sooner.`}
        >
          <SupportAccessClient initialEndsAt={grant ? grant.endsAt.toISOString() : null} />
        </SettingsCard>

        <SettingsCard title="What support can see">
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>{fillVocabulary("Your orders and bills, your {catalogue}, pre-orders and settings.", vocab)}</li>
            <li>The last 4 digits of a buyer&apos;s phone number, so you can tell them which order you mean.</li>
          </ul>
          <p className="mt-3 text-sm font-medium text-foreground">What support can&apos;t do</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
            <li>Change anything, take an order or make a sale.</li>
            <li>See your buyers&apos; names, full phone numbers, addresses, UPI reference numbers or payment screenshots.</li>
            <li>See your cost prices or your Razorpay keys.</li>
          </ul>
        </SettingsCard>

        <SettingsCard title="When support looked" description="Every time support opens a page of your store, it is listed here.">
          {views.length > 0 ? (
            <ul className="divide-y divide-border text-sm">
              {views.map((v, i) => (
                <li key={`${v.at.toISOString()}-${i}`} className="flex flex-wrap justify-between gap-x-3 py-2">
                  <span>Looked at {fillVocabulary(supportViewLabel(v.view), vocab)}</span>
                  <span className="tabular-nums text-muted-foreground">{formatIstDateTime(v.at)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">Support hasn&apos;t looked at your store.</p>
          )}
        </SettingsCard>
      </div>
    </>
  );
}
