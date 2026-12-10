/**
 * Local dev check of the store-builder approval flow against a THROWAWAY database.
 * Refuses any non-local DATABASE_URL.
 *
 *   npx tsx scripts/store-builder/verify-approval-flow.ts seed     → prints JSON { email, password, draftId, revision, approvalUrl, previewUrl, apiKeyId, userId }
 *   npx tsx scripts/store-builder/verify-approval-flow.ts confirm <draftId> <revision> <apiKeyId> <userId>
 *                                                                 → tries confirm_store_draft as the agent would
 *
 * The approval itself is NOT done here: it has to happen on /approve/<id> in a signed-in browser,
 * which is the point of the check (scripts/store-builder/verify-approval-flow.mjs drives that part).
 */
import { randomBytes } from "node:crypto";

import { homeBakeryFromProfile } from "../../tests/store-builder/fixtures/extractions";

const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  console.error("verify-approval-flow refuses a non-local DATABASE_URL");
  process.exit(1);
}

async function main() {
  const [{ prisma }, { hashPassword }, { createApiKey }, { extractionToDraft }, drafts, approvals, commit] =
    await Promise.all([
      import("@/lib/prisma"),
      import("@/lib/password"),
      import("@/lib/store-builder/api-keys-server"),
      import("@/lib/store-builder/draft-map"),
      import("@/lib/store-builder/drafts-server"),
      import("@/lib/store-builder/approvals-server"),
      import("@/lib/store-builder/commit-server"),
    ]);
  const [cmd, ...args] = process.argv.slice(2);

  if (cmd === "seed") {
    const tag = randomBytes(3).toString("hex");
    const email = `sb-verify-${tag}@example.com`;
    const password = `Verify-${randomBytes(6).toString("hex")}!`;
    const user = await prisma.user.create({
      data: { email, name: "Store builder check", role: "SALES", passwordHash: await hashPassword(password) },
    });
    const { summary } = await createApiKey({ id: user.id, role: user.role }, "verify script");
    const caller = { userId: user.id, apiKeyId: summary.id, scopes: ["demo_store:create"], channel: "mcp" as const };
    const draft = await drafts.createDraft(caller, extractionToDraft(homeBakeryFromProfile), { source: "create" });
    const req = await approvals.requestApproval(caller, draft.id);
    console.log(
      JSON.stringify({
        email,
        password,
        userId: user.id,
        apiKeyId: summary.id,
        draftId: draft.id,
        revision: req.revision,
        approvalUrl: req.approvalUrl,
        previewUrl: draft.previewUrl,
      }),
    );
  } else if (cmd === "confirm") {
    const [draftId, revision, apiKeyId, userId] = args;
    const caller = { userId, apiKeyId, scopes: ["demo_store:create"], channel: "mcp" as const };
    try {
      const r = await commit.confirmDraft(caller, draftId, Number(revision));
      console.log(JSON.stringify({ ok: true, ...r }));
    } catch (err) {
      const e = err as { code?: string; message?: string };
      console.log(JSON.stringify({ ok: false, code: e.code, message: e.message }));
    }
  } else {
    console.error("usage: seed | confirm <draftId> <revision> <apiKeyId> <userId>");
    process.exitCode = 2;
  }
  await prisma.$disconnect();
}

void main();
