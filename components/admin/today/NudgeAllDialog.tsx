"use client";

import { useRef, useState } from "react";
import { Check } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogClose,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogTrigger,
} from "@/components/ui/responsive-dialog";
import { cn } from "@/lib/utils";

export type NudgeAllStore = { id: string; name: string; nudgeHref: string | null };

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * "Nudge all N": never sends and never opens several tabs from one tap. The admin opens each
 * store's wa.me link one at a time and taps send in WhatsApp itself. Opened marks live in
 * component state only and reset when the dialog closes.
 */
export function NudgeAllDialog({ stores }: { stores: NudgeAllStore[] }) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const firstLinkRef = useRef<HTMLAnchorElement | null>(null);
  const doneRef = useRef<HTMLButtonElement | null>(null);

  const n = stores.length;
  const withNumber = stores.filter((s) => s.nudgeHref).length;
  const openedCount = stores.filter((s) => opened.has(s.id)).length;
  const firstWithLink = stores.find((s) => s.nudgeHref)?.id;

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) setOpened(new Set());
  }

  function markOpened(id: string) {
    setOpened((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogTrigger asChild>
        <Button type="button" className="min-h-11 shrink-0">
          Nudge all {n.toLocaleString("en-IN")}
        </Button>
      </ResponsiveDialogTrigger>
      <ResponsiveDialogContent
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (firstLinkRef.current ?? doneRef.current)?.focus();
        }}
      >
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>
            Nudge {n.toLocaleString("en-IN")} {n === 1 ? "store" : "stores"} that never paid
          </ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            Each link opens WhatsApp with the message filled in. Nothing is sent until you tap send there.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody>
          <ul className="divide-y">
            {stores.map((s) => {
              const done = opened.has(s.id);
              return (
                <li key={s.id} className="flex items-center justify-between gap-3 py-2">
                  <p className="min-w-0 break-words font-semibold text-foreground">{s.name}</p>
                  {s.nudgeHref ? (
                    <div className="flex shrink-0 items-center gap-2">
                      {done ? (
                        <span className="inline-flex items-center gap-1 text-sm font-semibold text-success">
                          <Check className="size-4" aria-hidden="true" />
                          Opened
                        </span>
                      ) : null}
                      <a
                        ref={s.id === firstWithLink ? firstLinkRef : undefined}
                        href={s.nudgeHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => markOpened(s.id)}
                        className={cn(
                          "inline-flex min-h-11 items-center rounded-md border border-input bg-background px-3 text-sm font-semibold hover:bg-accent hover:text-accent-foreground",
                          FOCUS,
                        )}
                      >
                        Open WhatsApp<span className="sr-only"> for {s.name}, opens in a new tab</span>
                      </a>
                    </div>
                  ) : (
                    <p className="shrink-0 text-sm text-muted-foreground">No WhatsApp number saved</p>
                  )}
                </li>
              );
            })}
          </ul>
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter className="items-center md:justify-between">
          <p aria-live="polite" className="text-sm text-muted-foreground tabular-nums">
            {openedCount.toLocaleString("en-IN")} of {withNumber.toLocaleString("en-IN")} opened
          </p>
          <ResponsiveDialogClose asChild>
            <Button ref={doneRef} type="button" variant="outline" className="min-h-11">
              Done
            </Button>
          </ResponsiveDialogClose>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
