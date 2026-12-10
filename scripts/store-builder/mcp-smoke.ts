/**
 * Local smoke test of the store-builder MCP server with a real MCP client over stdio.
 * THROWAWAY database only (refuses a non-local DATABASE_URL).
 *
 *   DATABASE_URL=postgresql://ci@localhost:5433/awz_f AUTH_SECRET=<32+ chars> AUTH_URL=http://localhost:3000 \
 *   DEMO_OWNER_EMAIL=demo-owner@example.com npx tsx scripts/store-builder/mcp-smoke.ts
 *
 * Seeds a SALES user and an API key, starts scripts/store-builder/mcp-stdio.ts as a child process
 * with that key, and drives it with the SDK Client: list tools and resources, create a draft from
 * a fixture extraction (no model call), revise it with a patch, request approval, check that
 * confirm is refused without the owner's approval. Cleans up its rows. Prints a short report.
 */
import { randomBytes } from "node:crypto";
import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { homeBakeryFromProfile } from "../../tests/store-builder/fixtures/extractions";

const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  console.error("mcp-smoke refuses a non-local DATABASE_URL");
  process.exit(1);
}

type ToolText = { content: { type: string; text: string }[]; isError?: boolean };
const parse = (r: unknown) => JSON.parse((r as ToolText).content[0]!.text) as Record<string, unknown>;

async function main() {
  const [{ prisma }, { createApiKey }] = await Promise.all([import("@/lib/prisma"), import("@/lib/store-builder/api-keys-server")]);
  const tag = randomBytes(3).toString("hex");
  const user = await prisma.user.create({ data: { email: `sb-mcp-smoke-${tag}@example.com`, name: "MCP smoke", role: "SALES" } });
  const { key } = await createApiKey({ id: user.id, role: user.role }, "MCP smoke");
  const report: string[] = [];
  let failed = false;
  const check = (ok: boolean, what: string) => {
    report.push(`${ok ? "ok  " : "FAIL"} ${what}`);
    if (!ok) failed = true;
  };

  const transport = new StdioClientTransport({
    command: process.platform === "win32" ? "npx.cmd" : "npx",
    args: ["tsx", path.join("scripts", "store-builder", "mcp-stdio.ts")],
    env: { ...(process.env as Record<string, string>), AWAAZDO_API_KEY: key },
    stderr: "pipe",
  });
  const client = new Client({ name: "awaazdo-mcp-smoke", version: "0" });
  try {
    await client.connect(transport);
    const info = client.getServerVersion();
    check(info?.name === "awaazdo-store-builder", `initialize → ${info?.name} ${info?.version}`);

    const { tools } = await client.listTools();
    check(tools.length === 9, `tools/list → ${tools.map((t) => t.name).join(", ")}`);
    const { resources } = await client.listResources();
    check(resources.length === 3, `resources/list → ${resources.map((r) => r.uri).join(", ")}`);

    const created = parse(await client.callTool({ name: "create_store_draft", arguments: { extraction: homeBakeryFromProfile } }));
    const draftId = created.draft_id as string;
    check(typeof draftId === "string" && created.revision === 1, `create_store_draft → ${draftId} rev ${created.revision}, ${created.item_count} items, ${created.items_without_price} without a price`);

    const patched = parse(
      await client.callTool({
        name: "update_store_draft",
        arguments: { draft_id: draftId, patch: { ops: [{ op: "set_item", match: "Chocolate Truffle Cake", set: { pricePaise: 90000 } }] } },
      }),
    );
    check(patched.revision === 2, `update_store_draft (patch) → rev ${patched.revision}`);

    const req = parse(await client.callTool({ name: "request_store_approval", arguments: { draft_id: draftId } }));
    check(typeof req.approval_url === "string" && req.revision === 2, `request_store_approval → ${String(req.approval_url).replace(/[a-z0-9]+$/, "<id>")} rev ${req.revision}`);

    const got = parse(await client.callTool({ name: "get_store_draft", arguments: { draft_id: draftId } }));
    check(got.approval_status === "pending", `get_store_draft → approval_status ${got.approval_status}`);

    const confirm = await client.callTool({ name: "confirm_store_draft", arguments: { draft_id: draftId, revision: 2 } });
    const c = parse(confirm);
    check((confirm as ToolText).isError === true && c.error === "approval_required", `confirm_store_draft without the owner's approval → ${c.error}`);

    const bad = parse(await client.callTool({ name: "get_store_draft", arguments: {} }));
    check(bad.error === "invalid_input", `get_store_draft {} → ${bad.error}`);
  } finally {
    await client.close().catch(() => undefined);
    await prisma.storeDraft.deleteMany({ where: { ownerUserId: user.id } });
    await prisma.mcpApiKey.deleteMany({ where: { userId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
    await prisma.$disconnect();
  }
  console.log(report.join("\n"));
  process.exit(failed ? 1 : 0);
}

main().catch((err: unknown) => {
  console.error("mcp-smoke failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
