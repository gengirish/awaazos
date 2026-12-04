import Link from "next/link";
import { notFound } from "next/navigation";

import { BRAND_NAME } from "@/lib/brand";
import { AuthError, requirePlatformRole } from "@/lib/rbac";
import { IMAGE_MAX_BYTES, MAX_IMAGES_PER_CALL } from "@/lib/store-builder/constants";
import { listStoreDraftsOp } from "@/lib/store-builder/service";
import { SCOPE_DEMO_STORE_CREATE } from "@/lib/store-builder/types";

import { StoreBuilderChat, type DraftListItem } from "./StoreBuilderChat";

export const dynamic = "force-dynamic";
export const metadata = { title: `Store builder — ${BRAND_NAME}` };

/** Below Vercel's 4.5 MB body limit; matches CHAT_MAX_BODY_BYTES in app/api/admin/store-builder/shared.ts. */
const MAX_BODY_BYTES = 4_000_000;

/**
 * /admin/store-builder — platform SALES+ (404 for anyone else). Build a demo store by chatting:
 * a thin adapter over lib/store-builder/service.ts, the same operations the MCP tools use.
 * Each user sees only their own drafts. The store is created only after the user approves the
 * exact revision on /approve/<id> in their own signed-in session.
 */
export default async function StoreBuilderPage() {
  let userId: string;
  try {
    ({
      user: { id: userId },
    } = await requirePlatformRole("SALES"));
  } catch (err) {
    if (err instanceof AuthError) notFound();
    throw err;
  }

  const { drafts } = await listStoreDraftsOp({
    userId,
    apiKeyId: null,
    scopes: [SCOPE_DEMO_STORE_CREATE],
    channel: "web_chat",
  });

  return (
    <div className="min-h-screen bg-background p-4 pb-10 md:p-6">
      <a href="#main" className="sr-only focus:not-sr-only">
        Skip to the chat
      </a>
      <header className="mx-auto mb-6 max-w-5xl">
        <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Internal · Outreach</p>
        <h1 className="mt-1 font-display text-3xl font-bold text-foreground">Store builder</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Describe a seller or send screenshots of their profile, menu or products. You get a draft demo store to
          check and correct by chatting. Nothing is created until you approve it yourself, and nothing is sent to
          the seller.
        </p>
        <nav aria-label="Admin" className="mt-2 flex flex-wrap gap-x-5">
          <Link
            href="/admin/demo-stores"
            className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4"
          >
            Demo-store pipeline
          </Link>
          <Link
            href="/admin/mcp-keys"
            className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4"
          >
            Agent API keys
          </Link>
        </nav>
      </header>
      <main id="main" className="mx-auto max-w-5xl">
        <StoreBuilderChat
          initialDrafts={drafts as DraftListItem[]}
          maxImages={MAX_IMAGES_PER_CALL}
          maxImageBytes={IMAGE_MAX_BYTES}
          maxBodyBytes={MAX_BODY_BYTES}
        />
      </main>
    </div>
  );
}
