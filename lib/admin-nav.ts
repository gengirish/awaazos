/**
 * The single role table for the admin sidebar. Pure and client-safe. Each item's
 * `roles` must mirror that page's own `requirePlatformRole` guard (an explicit
 * allow-list, not a rank), so a link never shows for a role the page would 404.
 */
import type { UserRole } from "@prisma/client";

export type AdminNavBadgeKey = "atRisk" | "pipeline" | "claims";

export type AdminNavItem = {
  href: string;
  label: string;
  roles: readonly UserRole[];
  badge?: AdminNavBadgeKey;
  icon?: "today" | "metrics";
};

export type AdminNavGroup = { label: string | null; items: AdminNavItem[] };

const S: UserRole = "SUPER_ADMIN";
const A: UserRole = "ADMIN";
const L: UserRole = "SALES";

export const ADMIN_NAV: readonly AdminNavGroup[] = [
  {
    label: null,
    items: [
      { href: "/admin", label: "Today", roles: [S, A, L], icon: "today" },
      { href: "/admin/metrics", label: "Weekly metrics", roles: [S, A], icon: "metrics" },
    ],
  },
  {
    label: "Grow",
    items: [
      { href: "/admin/demo-stores", label: "Demo-store pipeline", roles: [S, A, L], badge: "pipeline" },
      { href: "/admin/demo-claims", label: "Store claims (Instagram)", roles: [S, A], badge: "claims" },
      { href: "/admin/store-builder", label: "Store builder", roles: [S, A, L] },
      { href: "/admin/referrals", label: "Referrals", roles: [S] },
      { href: "/admin/affiliates", label: "Partners", roles: [S] },
      { href: "/admin/communities", label: "Community pages", roles: [S, A] },
    ],
  },
  {
    label: "Sellers",
    items: [
      { href: "/admin/vendors", label: "Stores & free access", roles: [S], badge: "atRisk" },
      { href: "/admin/survey", label: "Owner survey", roles: [S] },
    ],
  },
  {
    label: "Money",
    items: [
      { href: "/admin/earnings", label: "Sales earnings", roles: [S, L] },
      { href: "/admin/pricing", label: "Pricing calculator", roles: [S, A] },
    ],
  },
  {
    label: "Plan & settings",
    items: [
      { href: "/admin/bets", label: "Bets & timeline", roles: [S, A] },
      { href: "/admin/admins", label: "Admins & invites", roles: [S] },
      { href: "/admin/mcp-keys", label: "Agent API keys", roles: [S, A, L] },
    ],
  },
];

/** The groups (and items) a role may see; groups left empty are dropped. */
export function visibleAdminNav(role: UserRole): AdminNavGroup[] {
  return ADMIN_NAV.map((g) => ({ label: g.label, items: g.items.filter((i) => i.roles.includes(role)) })).filter(
    (g) => g.items.length > 0,
  );
}

/** `/admin` is active only on itself; any other link also on its sub-pages. */
export function isActiveAdminHref(href: string, pathname: string): boolean {
  if (href === "/admin") return pathname === "/admin";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export const ADMIN_ROLE_LABEL: Record<UserRole, string> = {
  SUPER_ADMIN: "Super admin",
  ADMIN: "Admin",
  SALES: "Sales",
  USER: "User",
};

/** Up to two capital letters: "Girish Hiremath" → "GH", "a@b.com" → "A". */
export function adminInitials(nameOrEmail: string): string {
  const base = nameOrEmail.includes("@") && !nameOrEmail.includes(" ") ? nameOrEmail.split("@")[0]! : nameOrEmail;
  const words = base.split(/[\s._-]+/).filter(Boolean);
  const letters = words.map((w) => Array.from(w)[0]!).join("");
  return Array.from(letters).slice(0, 2).join("").toUpperCase();
}

export const ADMIN_NAV_BADGE_SR: Record<AdminNavBadgeKey, (n: number) => string> = {
  atRisk: (n) => `${n} at risk`,
  pipeline: (n) => `${n} in today's queue`,
  claims: (n) => `${n} waiting`,
};
