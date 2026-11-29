"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { formatIstDateTime } from "@/lib/datetime";
import {
  DEFAULT_SUPPORT_ACCESS_HOURS,
  SUPPORT_ACCESS_HOURS,
  supportAccessHoursLabel,
  type SupportAccessHours,
} from "@/lib/support-access";

/** Settings → Help from support: the owner's switch. Rules in lib/support-access.ts. */
export type SupportAccessClientProps = {
  /** ISO end of the live grant, or null when support access is off. */
  initialEndsAt: string | null;
};

export function SupportAccessClient({ initialEndsAt }: SupportAccessClientProps) {
  const router = useRouter();
  const [endsAt, setEndsAt] = useState<string | null>(initialEndsAt);
  const [pending, startTransition] = useTransition();

  async function send(method: "POST" | "DELETE", hours?: SupportAccessHours): Promise<unknown | null> {
    try {
      const res = await fetch("/api/vendor/support-access", {
        method,
        headers: hours ? { "Content-Type": "application/json" } : undefined,
        credentials: "include",
        body: hours ? JSON.stringify({ hours }) : undefined,
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toast.error(data.error ?? "Could not save. Please try again.");
        return null;
      }
      return data;
    } catch {
      toast.error("Network error — please try again.");
      return null;
    }
  }

  function turnOn(hours: SupportAccessHours) {
    startTransition(async () => {
      const data = (await send("POST", hours)) as { data?: { grant?: { endsAt: string } } } | null;
      const next = data?.data?.grant?.endsAt;
      if (next) {
        setEndsAt(next);
        toast.success(`Support can see your store for ${supportAccessHoursLabel(hours)}.`);
        router.refresh();
      }
    });
  }

  function turnOff() {
    startTransition(async () => {
      if (await send("DELETE")) {
        setEndsAt(null);
        toast.success("Support access is off.");
        router.refresh();
      }
    });
  }

  const others = SUPPORT_ACCESS_HOURS.filter((h) => h !== DEFAULT_SUPPORT_ACCESS_HOURS);

  return (
    <div className="space-y-3">
      <p role="status" aria-live="polite" className="text-sm font-medium text-foreground">
        {endsAt ? `On: support can see your store until ${formatIstDateTime(endsAt)}.` : "Off: support can't see your store."}
      </p>
      {endsAt ? (
        <Button type="button" variant="outline" disabled={pending} onClick={turnOff}>
          Turn off now
        </Button>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={pending} onClick={() => turnOn(DEFAULT_SUPPORT_ACCESS_HOURS)}>
            Turn on for {supportAccessHoursLabel(DEFAULT_SUPPORT_ACCESS_HOURS)}
          </Button>
          {others.map((hours) => (
            <Button key={hours} type="button" variant="outline" disabled={pending} onClick={() => turnOn(hours)}>
              Turn on for {supportAccessHoursLabel(hours)}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
