import { notFound } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { BRAND_NAME } from "@/lib/brand";
import { formatIstDate, formatIstDateTime } from "@/lib/datetime";
import { AuthError, requirePlatformRole } from "@/lib/rbac";
import { MAX_ACTIVE_KEYS_PER_USER, roleCanManageAllApiKeys } from "@/lib/store-builder/api-keys";
import { listApiKeys, type ApiKeySummary } from "@/lib/store-builder/api-keys-server";

import { McpKeyCreate, McpKeyRevoke } from "./McpKeyControls";

export const dynamic = "force-dynamic";
export const metadata = { title: `Agent API keys — ${BRAND_NAME}` };

/**
 * /admin/mcp-keys — platform SALES+ (404 for anyone else). Keys an AI agent uses to build
 * demo stores through the store-builder MCP server (lib/store-builder/api-keys-server.ts).
 * Everyone manages their own; ADMIN+ also sees and can revoke everyone's.
 */
export default async function McpKeysPage() {
  let user: Awaited<ReturnType<typeof requirePlatformRole>>["user"];
  try {
    ({ user } = await requirePlatformRole("SALES"));
  } catch (err) {
    if (err instanceof AuthError) notFound();
    throw err;
  }

  const manageAll = roleCanManageAllApiKeys(user.role);
  const keys = await listApiKeys(user, { all: manageAll });
  const mine = keys.filter((k) => k.owner.id === user.id);
  const others = keys.filter((k) => k.owner.id !== user.id);
  const activeMine = mine.filter((k) => k.kind === "API_KEY" && k.status === "active").length;
  const atCap = activeMine >= MAX_ACTIVE_KEYS_PER_USER;

  return (
    <>
      <header className="mx-auto mb-6 max-w-3xl">
        <h1 className="font-display text-3xl font-bold text-foreground">Agent API keys</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          An AI agent uses one of these keys to build demo stores in your name through the {BRAND_NAME} store builder.
          Each key can make a limited number of drafts and stores a day, and every store still needs your approval
          before it goes live. You can have {MAX_ACTIVE_KEYS_PER_USER} active keys. Apps you connect from claude.ai
          or ChatGPT sign in instead of using a key; they are listed here too, marked Connected app.
        </p>
      </header>

      <main id="main" className="mx-auto max-w-3xl space-y-8">
        <section aria-labelledby="create-heading" className="rounded-lg border bg-card p-4 shadow-xs sm:p-5">
          <h2 id="create-heading" className="text-lg font-semibold text-foreground">
            Make a key
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {atCap
              ? `You have ${MAX_ACTIVE_KEYS_PER_USER} active keys. Revoke one you no longer use to make another.`
              : `${activeMine} of ${MAX_ACTIVE_KEYS_PER_USER} active keys in use.`}
          </p>
          <div className="mt-4">
            <McpKeyCreate disabled={atCap} />
          </div>
        </section>

        <KeyList title="Your keys" headingId="mine-heading" keys={mine} showOwner={false} />
        {manageAll ? <KeyList title="Everyone else's keys" headingId="others-heading" keys={others} showOwner /> : null}
      </main>
    </>
  );
}

function KeyList({
  title,
  headingId,
  keys,
  showOwner,
}: {
  title: string;
  headingId: string;
  keys: ApiKeySummary[];
  showOwner: boolean;
}) {
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className="mb-3 text-lg font-semibold text-foreground">
        {title}
      </h2>
      {keys.length === 0 ? (
        <EmptyState title="No keys yet" description="Keys you make appear here." />
      ) : (
        <ul className="space-y-3">
          {keys.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4 shadow-xs">
              <div className="min-w-0 space-y-1">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="truncate font-medium text-foreground">{k.name}</span>
                  {k.kind === "OAUTH" ? <Badge variant="outline">Connected app</Badge> : null}
                  {k.status === "active" ? (
                    <Badge variant="secondary">Active</Badge>
                  ) : (
                    <Badge variant="outline">Revoked</Badge>
                  )}
                </p>
                {k.kind === "API_KEY" ? (
                  <p className="font-mono text-xs text-muted-foreground">
                    <span className="sr-only">Key starts with </span>
                    {k.keyPrefix}…
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">Signed in with OAuth</p>
                )}
                {showOwner ? (
                  <p className="truncate text-sm text-muted-foreground">{k.owner.name || k.owner.email}</p>
                ) : null}
                <p className="text-sm text-muted-foreground">
                  {k.kind === "OAUTH" ? "Connected" : "Made"} {formatIstDate(k.createdAt)} · last used{" "}
                  {k.lastUsedAt ? `${formatIstDateTime(k.lastUsedAt)} IST` : "never"}
                  {k.revokedAt ? ` · revoked ${formatIstDate(k.revokedAt)}` : ""}
                </p>
              </div>
              {k.status === "active" ? <McpKeyRevoke keyId={k.id} label={k.name} /> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
