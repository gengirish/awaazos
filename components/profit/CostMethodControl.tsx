"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { RadioOption } from "@/components/ui/radio-option";
import {
  COST_METHOD_SETTINGS,
  costMethodSentence,
  expenseCategoryLabel,
  resolveCostMethod,
  type CostMethod,
  type CostMethodSetting,
} from "@/lib/expense";
import type { StoreKind } from "@/lib/store-vocabulary";

type Props = {
  setting: CostMethodSetting;
  /** What AUTO or the saved choice comes to for this store. */
  resolved: CostMethod;
  kind: StoreKind;
  /** OWNER only; everyone else reads one sentence. */
  canEdit: boolean;
};

/**
 * "How we count your costs" (lib/expense.ts rule 4): one way per store, never
 * both, so nothing is counted twice. One tap saves.
 */
export function CostMethodControl({ setting, resolved, kind, canEdit }: Props) {
  const router = useRouter();
  const [value, setValue] = useState<CostMethodSetting>(setting);
  const [saving, setSaving] = useState(false);

  if (!canEdit) {
    return <p className="text-sm text-muted-foreground">{costMethodSentence(resolved, kind)}</p>;
  }

  const item = kind === "goods" ? "product" : "dish";
  const spendName = expenseCategoryLabel("stock", kind);
  const autoPicks = resolveCostMethod("AUTO", kind);
  const labels: Record<CostMethodSetting, { label: string; hint?: string }> = {
    AUTO: {
      label: "Automatic",
      hint:
        autoPicks === "ITEM_COST"
          ? `For your store this means: from the cost price on each ${item}.`
          : `For your store this means: from what you note under ${spendName}.`,
    },
    ITEM_COST: {
      label: `From the cost price on each ${item}`,
      hint: `Each sale keeps the ${item}'s cost. Stock you buy is not added again.`,
    },
    SPEND: {
      label: `From what I note under ${spendName}`,
      hint: "You add what you spent as expenses. Cost prices on items are not used.",
    },
  };

  async function choose(next: CostMethodSetting) {
    if (saving || next === value) return;
    const before = value;
    setValue(next);
    setSaving(true);
    try {
      const res = await fetch("/api/vendor", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ costMethod: next }),
      });
      if (!res.ok) {
        setValue(before);
        toast.error("Could not save. Try again.");
        return;
      }
      toast.success("Saved");
      router.refresh();
    } catch {
      setValue(before);
      toast.error("Could not save. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <fieldset className="space-y-2" disabled={saving}>
      <legend className="mb-1 text-sm font-medium">How we count the cost of what you sold</legend>
      {COST_METHOD_SETTINGS.map((s) => (
        <RadioOption
          key={s}
          name="cost-method"
          value={s}
          checked={value === s}
          onChange={() => void choose(s)}
          label={labels[s].label}
          hint={labels[s].hint}
        />
      ))}
    </fieldset>
  );
}
