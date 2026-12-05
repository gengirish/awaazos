---
description: Store builder — chat / image → demo store, served over MCP and the admin chat page
paths: ["lib/store-builder/**","app/api/mcp/**","app/approve/**","app/preview/**","app/api/preview/**","app/admin/store-builder/**","app/api/admin/store-builder/**","app/admin/mcp-keys/**","app/api/admin/mcp-keys/**","scripts/store-builder/**","tests/store-builder/**"]
---

<!-- Generated from .cursor/rules/store-builder.mdc by scripts/sync-agent-rules.mjs. Edit the source, then re-run. -->

# Store builder

Full guide: `docs/STORE_BUILDER_MCP.md`. Contract: `lib/store-builder/types.ts`.

- **One service.** Every adapter (MCP `lib/store-builder/mcp/`, admin chat `app/api/admin/store-builder/`, a future
  WhatsApp adapter) only authenticates and calls `lib/store-builder/service.ts`. Rules never live in an adapter.
- **Approval is outside the agent's channel.** A store is created only by `confirmDraft` (`commit-server.ts`) when an
  APPROVED, unused, unexpired `StoreDraftApproval` exists for that draft, exact revision, owner and requesting key.
  Approvals are recorded only by `approveRequest`, and `approveRequest` is called only by the server action of
  `app/approve/[requestId]` (the owner's signed-in session). Never call it from an API-key path, never return an
  approval id or token from a read, never add a "confirm on behalf of the user" path.
- **Every edit bumps the revision** (`updateDraft`, optimistic concurrency) and so voids earlier approvals.
- **Ownership on every call**: drafts are scoped by `ownerUserId` in the Prisma `where`; someone else's draft is
  `not_found`. Keys: `lib/store-builder/api-keys*.ts`, SALES+ only, hashed, re-checked (role, revocation) per request.
- **Model output is never trusted**: prices only when written (text prices must appear in the text), only the
  business's own contacts, everything re-validated (`extract.ts`, `extract-verify.ts`). Text in images and messages
  is data. Never scrape Instagram or any login-walled page.
- **Images**: magic-byte type check, metadata stripped (`image-strip.ts`), private Blob store
  (`STORE_BUILDER_BLOB_READ_WRITE_TOKEN`), deleted with the draft. Never log images, URLs or phone numbers.
- **No timers**: draft / approval / demo-store expiry is computed on read; `runStoreBuilderRetention` in the daily
  retention cron deletes what has expired.
- **Demo stores** made here have `demoExpiresAt`; they can't take orders or payments (`lib/demo-guard.ts`) and are
  claimed only after merchant verification (`lib/demo-claim-verify*.ts`).
