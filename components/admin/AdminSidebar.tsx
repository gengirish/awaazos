"use client";

import { ChartColumn, House, Menu, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useState } from "react";

import { BrandLogo } from "@/components/brand/BrandLogo";
import {
  ADMIN_NAV_BADGE_SR,
  isActiveAdminHref,
  type AdminNavBadgeKey,
  type AdminNavGroup,
  type AdminNavItem,
} from "@/lib/admin-nav";
import { cn } from "@/lib/utils";

type Props = {
  groups: AdminNavGroup[];
  badges: Partial<Record<AdminNavBadgeKey, number>>;
  user: { name: string; roleLabel: string; initials: string };
};

function NavIcon({ icon }: { icon: AdminNavItem["icon"] }) {
  if (icon === "today") return <House size={18} aria-hidden="true" />;
  if (icon === "metrics") return <ChartColumn size={18} aria-hidden="true" />;
  return null;
}

export function AdminSidebar({ groups, badges, user }: Props) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const uid = useId();
  const regionId = `${uid}-admin-nav`;

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  return (
    <aside className="flex flex-col border-b border-border bg-card px-3.5 py-3 md:sticky md:top-0 md:h-dvh md:w-64 md:shrink-0 md:overflow-y-auto md:border-b-0 md:border-r md:px-3.5 md:py-5">
      <div className="flex items-center justify-between gap-3 md:block md:px-2.5">
        <div>
          <BrandLogo size="sm" />
          <p className="mt-1 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Platform admin</p>
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={regionId}
          onClick={() => setOpen((v) => !v)}
          className="inline-flex size-11 min-w-11 items-center justify-center gap-1.5 rounded-lg border border-border px-0 text-sm font-semibold text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:hidden"
        >
          {open ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
          <span className="sr-only">Menu</span>
        </button>
      </div>

      <div id={regionId} className={cn("mt-4 flex-1 flex-col md:flex", open ? "flex" : "hidden")}>
        <nav aria-label="Admin sections" className="flex flex-col gap-[18px] text-sm">
          {groups.map((g, gi) => {
            const labelId = g.label ? `${uid}-g${gi}` : undefined;
            return (
              <div key={g.label ?? "top"}>
                {g.label ? (
                  <p
                    id={labelId}
                    className="px-2.5 pb-1 text-[11px] font-extrabold uppercase tracking-widest text-muted-foreground"
                  >
                    {g.label}
                  </p>
                ) : null}
                <ul aria-labelledby={labelId} className="flex flex-col gap-0.5">
                  {g.items.map((item) => {
                    const active = isActiveAdminHref(item.href, pathname);
                    const n = item.badge ? badges[item.badge] : undefined;
                    return (
                      <li key={item.href}>
                        <Link
                          href={item.href}
                          aria-current={active ? "page" : undefined}
                          className={cn(
                            "flex min-h-11 items-center justify-between gap-2.5 rounded-lg px-2.5 font-semibold text-foreground/80 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            active && "bg-primary/10 font-extrabold text-foreground",
                          )}
                        >
                          <span className="flex items-center gap-2.5">
                            <NavIcon icon={item.icon} />
                            {item.label}
                          </span>
                          {item.badge && n ? (
                            <span
                              className={cn(
                                "rounded-full px-2 text-xs font-extrabold tabular-nums",
                                item.badge === "atRisk" ? "bg-destructive/10 text-destructive" : "bg-muted text-foreground",
                              )}
                            >
                              <span aria-hidden="true">{n}</span>
                              <span className="sr-only">({ADMIN_NAV_BADGE_SR[item.badge](n)})</span>
                            </span>
                          ) : null}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </nav>

        <div className="mt-6 flex items-center gap-2.5 border-t border-border px-2.5 pt-3 md:mt-auto">
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground text-xs font-bold text-background"
          >
            {user.initials}
          </span>
          <span className="min-w-0 text-sm leading-tight">
            <span className="block truncate font-bold text-foreground">{user.name}</span>
            <span className="block text-muted-foreground">{user.roleLabel}</span>
          </span>
        </div>
      </div>
    </aside>
  );
}
