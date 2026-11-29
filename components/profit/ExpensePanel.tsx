"use client";

import { Plus, Receipt } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { formatINR, paiseToRupees } from "@/lib/currency";
import { expenseCategoryLabel, isDayKey, MAX_EXPENSE_NOTE, MAX_EXPENSE_PAISE, type ExpenseDto } from "@/lib/expense";
import { parseCostInput } from "@/lib/item-cost";
import { paiseToRupeeInput } from "@/lib/menu-voice";
import type { StoreKind } from "@/lib/store-vocabulary";

type Props = {
  expenses: ExpenseDto[];
  categories: { key: string; label: string }[];
  /** Today's IST day, "YYYY-MM-DD". */
  todayKey: string;
  kind: StoreKind;
  /** Set on a pre-order's page: every entry is linked to it, and nothing repeats. */
  dropId?: string;
  /** Pre-selected category for a new entry. */
  defaultCategory?: string;
};

/** What the API's error codes say to a seller. */
const ERROR_TEXT: Record<string, string> = {
  future_day: "That date is in the future. Pick today or an earlier day.",
  before_records: "That date is too far back. Pick a more recent day.",
  ended_before_start: "A repeating cost can't stop before it starts.",
  repeat_with_drop: "A cost for one pre-order can't repeat every month.",
  drop_not_found: "That pre-order was not found. Reload the page and try again.",
  stock_counted_by_item_cost:
    "Your cost of goods already comes from the cost price on each item, so stock isn't added here. Pick another category.",
  expense_limit_reached: "You have reached the limit on saved expenses. Delete old ones first.",
};

async function errorMessage(res: Response): Promise<string> {
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (json.error && ERROR_TEXT[json.error]) return ERROR_TEXT[json.error];
  if (res.status === 400) return "Check the amount and date, then try again.";
  if (res.status === 403) return "Only a manager or owner can change expenses.";
  return "Could not save. Try again.";
}

/** "2026-11-25" to "25/11/2026" (days are IST calendar keys, so no time-zone maths). */
function formatDay(key: string): string {
  const [y, m, d] = key.split("-");
  return `${d}/${m}/${y}`;
}

/**
 * Expenses: add, edit, delete and stop a repeating cost (lib/expense.ts). Used
 * on the Profit tab (every expense of the period) and on a pre-order's Money
 * page (`dropId`). Totals are server-rendered, so every write ends in
 * `router.refresh()`.
 */
export function ExpensePanel({ expenses, categories, todayKey, kind, dropId, defaultCategory }: Props) {
  const router = useRouter();
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<ExpenseDto | null>(null);
  const [amountText, setAmountText] = useState("");
  const [category, setCategory] = useState("");
  const [spentOn, setSpentOn] = useState(todayKey);
  const [note, setNote] = useState("");
  const [repeats, setRepeats] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<ExpenseDto | null>(null);

  const firstCategory = categories.find((c) => c.key === defaultCategory)?.key ?? categories[0]?.key ?? "other";

  // An old row may sit in a category new entries no longer offer (stock under item costs).
  const options =
    editing && !categories.some((c) => c.key === editing.category)
      ? [...categories, { key: editing.category, label: expenseCategoryLabel(editing.category, kind) }]
      : categories;

  function openNew() {
    setEditing(null);
    setAmountText("");
    setCategory(firstCategory);
    setSpentOn(todayKey);
    setNote("");
    setRepeats(false);
    setError(null);
    setOpen(true);
  }

  function openEdit(row: ExpenseDto) {
    setEditing(row);
    setAmountText(paiseToRupeeInput(row.amountPaise));
    setCategory(row.category);
    setSpentOn(row.spentOn);
    setNote(row.note ?? "");
    setRepeats(row.repeatsMonthly);
    setError(null);
    setOpen(true);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const amount = parseCostInput(amountText);
    if ("error" in amount) {
      setError(amount.error.replace(/^Enter the cost/, "Enter the amount").replace(/^Cost looks/, "Amount looks"));
      return;
    }
    if (amount.paise === null || amount.paise <= 0) {
      setError("Enter how much you spent");
      return;
    }
    if (amount.paise > MAX_EXPENSE_PAISE) {
      setError("Amount looks too high. Check it");
      return;
    }
    if (!isDayKey(spentOn)) {
      setError("Pick the date you spent it");
      return;
    }
    if (spentOn > todayKey) {
      setError(ERROR_TEXT.future_day);
      return;
    }

    const body = {
      amountInRupees: paiseToRupees(amount.paise),
      category,
      spentOn,
      note: note.trim() === "" ? null : note.trim(),
      ...(dropId ? {} : { repeatsMonthly: repeats }),
      ...(!editing && dropId ? { dropId } : {}),
    };

    setSaving(true);
    setError(null);
    try {
      const res = await fetch(editing ? `/api/expenses/${editing.id}` : "/api/expenses", {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        setError(await errorMessage(res));
        return;
      }
      toast.success(editing ? "Expense updated" : "Expense saved");
      setOpen(false);
      router.refresh();
    } catch {
      setError("Could not save. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  async function remove(row: ExpenseDto) {
    try {
      const res = await fetch(`/api/expenses/${row.id}`, { method: "DELETE" });
      if (!res.ok) {
        toast.error(await errorMessage(res));
        return;
      }
      toast.success("Expense deleted");
      router.refresh();
    } catch {
      toast.error("Could not delete. Try again.");
    }
  }

  async function stopRepeating(row: ExpenseDto) {
    try {
      const res = await fetch(`/api/expenses/${row.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endedOn: todayKey }),
      });
      if (!res.ok) {
        toast.error(await errorMessage(res));
        return;
      }
      toast.success("It will not count from next month");
      router.refresh();
    } catch {
      toast.error("Could not save. Try again.");
    }
  }

  const amountId = `${uid}-amount`;
  const categoryId = `${uid}-category`;
  const dateId = `${uid}-date`;
  const noteId = `${uid}-note`;
  const repeatId = `${uid}-repeat`;
  const errorId = `${uid}-error`;

  return (
    <section aria-label="Expenses" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-display text-base font-semibold">{dropId ? "Spent on this pre-order" : "Expenses"}</h3>
        <Button type="button" className="min-h-11" onClick={openNew}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Add expense
        </Button>
      </div>

      {expenses.length === 0 ? (
        <EmptyState
          icon={Receipt}
          description={
            dropId
              ? "Nothing noted for this pre-order yet. Add what you spent on it."
              : "No expenses noted for this period. Add packaging, gas, delivery, ads, rent and the rest."
          }
        />
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {expenses.map((row) => {
            const label = expenseCategoryLabel(row.category, kind);
            return (
              <li key={row.id} className="flex flex-col">
                <button
                  type="button"
                  onClick={() => openEdit(row)}
                  aria-label={`Edit ${label} expense of ${formatINR(row.amountPaise)} on ${formatDay(row.spentOn)}`}
                  className="flex min-h-11 w-full items-start justify-between gap-3 rounded-t-xl px-3 py-2.5 text-left hover:bg-muted/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="min-w-0 space-y-0.5">
                    <span className="block text-sm font-medium">{label}</span>
                    {row.note ? (
                      <span className="block text-sm text-muted-foreground [overflow-wrap:anywhere]">{row.note}</span>
                    ) : null}
                    <span className="block text-xs text-muted-foreground">
                      {formatDay(row.spentOn)}
                      {row.repeatsMonthly ? (
                        <>
                          {" · "}
                          <span className="font-medium">Every month</span>
                          {row.endedOn ? ` until ${formatDay(row.endedOn)}` : ""}
                        </>
                      ) : null}
                    </span>
                  </span>
                  <span className="shrink-0 text-sm font-semibold tabular-nums">{formatINR(row.amountPaise)}</span>
                </button>
                <div className="flex flex-wrap justify-end gap-1 px-2 pb-1">
                  {row.repeatsMonthly && !row.endedOn ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="min-h-11"
                      onClick={() => void stopRepeating(row)}
                    >
                      Stop repeating
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-11 text-destructive hover:text-destructive"
                    aria-label={`Delete ${label} expense of ${formatINR(row.amountPaise)}`}
                    onClick={() => setDeleting(row)}
                  >
                    Delete
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <ResponsiveDialog open={open} onOpenChange={(o) => !saving && setOpen(o)}>
        <ResponsiveDialogContent>
          <form onSubmit={save} className="flex min-h-0 flex-1 flex-col" noValidate>
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>{editing ? "Edit expense" : "Add expense"}</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>
                {dropId ? "Money you spent on this pre-order." : "Money you spent running your store."}
              </ResponsiveDialogDescription>
            </ResponsiveDialogHeader>
            <ResponsiveDialogBody className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor={amountId} className="block text-sm font-medium">
                  Amount (₹)
                </label>
                <Input
                  id={amountId}
                  inputMode="decimal"
                  autoComplete="off"
                  autoFocus
                  placeholder="e.g. 450"
                  value={amountText}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? errorId : undefined}
                  onChange={(e) => {
                    setAmountText(e.target.value);
                    setError(null);
                  }}
                  className="h-11"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor={categoryId} className="block text-sm font-medium">
                  Category
                </label>
                <Select value={category} onValueChange={setCategory}>
                  <SelectTrigger id={categoryId} className="min-h-11">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {options.map((c) => (
                      <SelectItem key={c.key} value={c.key}>
                        {c.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <label htmlFor={dateId} className="block text-sm font-medium">
                  Date
                </label>
                <Input
                  id={dateId}
                  type="date"
                  value={spentOn}
                  max={todayKey}
                  onChange={(e) => {
                    setSpentOn(e.target.value);
                    setError(null);
                  }}
                  className="h-11"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor={noteId} className="block text-sm font-medium">
                  Note (optional)
                </label>
                <Input
                  id={noteId}
                  maxLength={MAX_EXPENSE_NOTE}
                  autoComplete="off"
                  placeholder="e.g. Gas cylinder"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  className="h-11"
                />
              </div>
              {dropId ? null : (
                <div className="flex items-center justify-between gap-3">
                  <label htmlFor={repeatId} className="text-sm font-medium">
                    Every month
                    <span className="block text-xs font-normal text-muted-foreground">
                      For rent, wages and other costs that come back each month.
                    </span>
                  </label>
                  <Switch id={repeatId} checked={repeats} onCheckedChange={setRepeats} />
                </div>
              )}
              {error ? (
                <p id={errorId} role="alert" className="text-sm font-medium text-destructive">
                  {error}
                </p>
              ) : null}
            </ResponsiveDialogBody>
            <ResponsiveDialogFooter>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setOpen(false)} disabled={saving}>
                Cancel
              </Button>
              <Button type="submit" className="min-h-11" disabled={saving}>
                Save
              </Button>
            </ResponsiveDialogFooter>
          </form>
        </ResponsiveDialogContent>
      </ResponsiveDialog>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => {
          if (!o) setDeleting(null);
        }}
        title="Delete this expense?"
        description={
          deleting
            ? `${expenseCategoryLabel(deleting.category, kind)}, ${formatINR(deleting.amountPaise)} on ${formatDay(deleting.spentOn)}. It will no longer count in what you kept.`
            : ""
        }
        confirmLabel="Delete"
        onConfirm={() => {
          if (deleting) void remove(deleting);
        }}
      />
    </section>
  );
}
