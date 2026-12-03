import type { StoreVocabulary } from "@/lib/store-vocabulary";
import { logSupportView } from "@/lib/support-access-server";
import { supportSettingsGroups } from "@/lib/support-view";
import { loadSupportSettings } from "@/lib/support-view-server";

/**
 * The Settings tab of the support view: the store's switches, grouped as the
 * seller's Settings list is. Numbers, keys, handles and links reach it as yes
 * / no or a count only (lib/support-view.ts rule 6).
 */
export async function SettingsTab({
  store,
  grantId,
  adminUserId,
  vocab,
}: {
  store: { id: string; slug: string; isActive: boolean };
  grantId: string;
  adminUserId: string;
  vocab: StoreVocabulary;
}) {
  await logSupportView({ id: grantId }, store.id, adminUserId, "settings");
  const loaded = await loadSupportSettings(store.id);
  const groups = [
    {
      title: "Store",
      rows: [
        ["Store link", `/s/${store.slug}`],
        ["Account active", store.isActive ? "Yes" : "No"],
      ] as [string, string][],
    },
    ...supportSettingsGroups(loaded, vocab),
  ];

  return (
    <section aria-labelledby="settings-heading">
      <h2 id="settings-heading" className="font-display text-xl font-semibold text-foreground">
        Settings
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        What the owner has switched on. Numbers, keys and links show only as saved or not.
      </p>
      <div className="mt-3 grid gap-4 md:grid-cols-2">
        {groups.map((g) => (
          <div key={g.title} className="rounded-lg border bg-card p-4">
            <h3 className="font-semibold text-foreground">{g.title}</h3>
            <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
              {g.rows.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-muted-foreground">{k}</dt>
                  <dd className="text-right">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </section>
  );
}
