import { notFound } from "next/navigation";

import { AdminSidebar } from "@/components/admin/AdminSidebar";
import { ADMIN_ROLE_LABEL, adminInitials, visibleAdminNav } from "@/lib/admin-nav";
import { loadAdminNavBadges } from "@/lib/admin-nav-badges-server";
import { AuthError, requirePlatformRole } from "@/lib/rbac";

// No loading.tsx under app/admin: it would turn the role 404 into a 200.
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  let user: Awaited<ReturnType<typeof requirePlatformRole>>["user"];
  try {
    ({ user } = await requirePlatformRole("SALES"));
  } catch (err) {
    if (err instanceof AuthError) notFound();
    throw err;
  }

  const groups = visibleAdminNav(user.role);
  const badges = await loadAdminNavBadges(user);
  const name = user.name?.trim() || user.email;

  return (
    <div data-admin-shell="" className="min-h-dvh bg-muted/40 md:flex">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-card focus:px-3 focus:py-2 focus:shadow"
      >
        Skip to main content
      </a>
      <AdminSidebar
        groups={groups}
        badges={badges}
        user={{ name, roleLabel: ADMIN_ROLE_LABEL[user.role], initials: adminInitials(name) }}
      />
      <div className="min-w-0 flex-1 p-4 pb-10 md:p-6">{children}</div>
    </div>
  );
}
