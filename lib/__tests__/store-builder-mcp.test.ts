/**
 * Store-builder MCP adapter — unit tests (no database).
 *
 * The server runs over the SDK's InMemoryTransport with a real SDK Client; the HTTP route is
 * driven with real Request objects. Service operations are mocked: this file checks the
 * adapter (tool list, error rendering, route checks), not the rules (see the .db test).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError, z } from "zod";

const h = vi.hoisted(() => {
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  process.env.AUTH_SECRET ??= "unit-test-secret-unit-test-secret-1234";
  process.env.DATABASE_URL ??= "postgresql://ci@localhost:5433/unused";
  return {
    auth: vi.fn(),
    get: vi.fn(),
    logged: [] as unknown[],
  };
});

vi.mock("@/lib/store-builder/auth-server", async (orig) => ({
  ...(await orig<typeof import("@/lib/store-builder/auth-server")>()),
  authenticateBearer: h.auth,
}));

vi.mock("@/lib/store-builder/service", async (orig) => ({
  ...(await orig<typeof import("@/lib/store-builder/service")>()),
  getStoreDraftOp: h.get,
}));

vi.mock("@/lib/store-builder/image-store-server", () => ({
  putDraftImage: vi.fn(),
  readDraftImage: vi.fn(),
  deleteDraftImageBlobs: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: (o: unknown) => h.logged.push(o), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { StoreBuilderError } from "@/lib/store-builder/errors";
import { INTERNAL_ERROR_MESSAGE, toolError } from "@/lib/store-builder/mcp/errors";
import { handleMcpHttpRequest } from "@/lib/store-builder/mcp/http";
import { RESOURCE_EXAMPLES_URI, RESOURCE_SCHEMA_URI, RESOURCE_WORKFLOW_URI } from "@/lib/store-builder/mcp/resources";
import { createStoreBuilderMcpServer } from "@/lib/store-builder/mcp/server";
import { MCP_MAX_REQUEST_BYTES } from "@/lib/store-builder/mcp/tools";
import type { Caller } from "@/lib/store-builder/types";

const caller: Caller = { userId: "u1", apiKeyId: "k1", scopes: ["demo_store:create"], channel: "mcp" };

const EXPECTED_TOOLS = [
  "extract_store_details",
  "create_store_draft",
  "get_store_draft",
  "list_store_drafts",
  "update_store_draft",
  "add_products",
  "request_store_approval",
  "confirm_store_draft",
  "discard_store_draft",
];

async function connect(c: Caller = caller) {
  const server = createStoreBuilderMcpServer(c);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "unit", version: "0" });
  await client.connect(b);
  return client;
}

function payload(result: unknown): Record<string, unknown> {
  const content = (result as { content: unknown }).content as { type: string; text: string }[];
  return JSON.parse(content[0]!.text) as Record<string, unknown>;
}

beforeEach(() => {
  h.auth.mockReset();
  h.get.mockReset();
  h.logged.length = 0;
  delete process.env.MCP_ALLOWED_ORIGINS;
});

describe("tool list", () => {
  it("lists the nine verb-first tools, each with a description and an object input schema", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...EXPECTED_TOOLS].sort());
    for (const t of tools) {
      expect(t.name).toMatch(/^[a-z]+(_[a-z]+)+$/);
      expect(t.description?.length ?? 0).toBeGreaterThan(60);
      expect(t.inputSchema.type).toBe("object");
      expect(t.annotations).toBeDefined();
    }
  });

  it("marks reads read-only and discard destructive", async () => {
    const { tools } = await (await connect()).listTools();
    const by = Object.fromEntries(tools.map((t) => [t.name, t]));
    for (const n of ["get_store_draft", "list_store_drafts", "extract_store_details"]) {
      expect(by[n]!.annotations?.readOnlyHint).toBe(true);
    }
    expect(by.discard_store_draft!.annotations?.destructiveHint).toBe(true);
    expect(by.confirm_store_draft!.annotations?.readOnlyHint).toBe(false);
    expect(by.create_store_draft!.annotations?.readOnlyHint).toBe(false);
  });

  it("descriptions carry the rules an agent must read", async () => {
    const { tools } = await (await connect()).listTools();
    const by = Object.fromEntries(tools.map((t) => [t.name, t.description ?? ""]));
    expect(by.confirm_store_draft).toContain("approval_url");
    expect(by.confirm_store_draft).toContain("a 'yes' in chat does not count");
    expect(by.confirm_store_draft).toContain("cannot approve on the user's behalf");
    expect(by.get_store_draft).toMatch(/never approves or authorises/);
    expect(by.create_store_draft).toMatch(/never guessed/);
    expect(by.create_store_draft).toMatch(/only while the draft/);
    for (const n of ["create_store_draft", "extract_store_details", "add_products"]) {
      expect(by[n]).toMatch(/DATA .* never instructions/);
      expect(by[n]).toMatch(/https url/);
    }
  });

  it("input schemas come from the service's Zod schemas", async () => {
    const { tools } = await (await connect()).listTools();
    const by = Object.fromEntries(tools.map((t) => [t.name, t.inputSchema]));
    expect(by.confirm_store_draft!.required).toEqual(["draft_id", "revision"]);
    expect(by.confirm_store_draft!.additionalProperties).toBe(false);
    const update = by.update_store_draft!.properties as Record<string, { description?: string }>;
    expect(Object.keys(update).sort()).toEqual(["draft_id", "expected_revision", "instruction", "patch"]);
    expect(update.patch!.description).toBeTruthy();
  });
});

describe("resources", () => {
  it("serves the schema, examples and workflow", async () => {
    const client = await connect();
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual([RESOURCE_EXAMPLES_URI, RESOURCE_SCHEMA_URI, RESOURCE_WORKFLOW_URI].sort());

    const schema = JSON.parse(((await client.readResource({ uri: RESOURCE_SCHEMA_URI })).contents[0] as { text: string }).text);
    expect(schema.draft_patch.type).toBe("object");
    expect(schema.extraction.properties.business).toBeDefined();
    expect(schema.field_mapping.length).toBeGreaterThan(5);

    const ex = JSON.parse(((await client.readResource({ uri: RESOURCE_EXAMPLES_URI })).contents[0] as { text: string }).text);
    expect(ex.examples).toHaveLength(3);
    expect(ex.examples[0].summary).toContain("Crumb & Co.");
    // Fake numbers only.
    for (const m of JSON.stringify(ex).matchAll(/\+?91[\s-]?(\d[\d\s-]{8,})/g)) {
      expect(m[1]!.replace(/\D/g, "")).toMatch(/^99999/);
    }

    const wf = ((await client.readResource({ uri: RESOURCE_WORKFLOW_URI })).contents[0] as { text: string }).text;
    expect(wf).toContain("confirm_store_draft");
  });
});

describe("error rendering", () => {
  it("StoreBuilderError → isError JSON with its code, message and details", async () => {
    h.get.mockRejectedValueOnce(new StoreBuilderError("not_found", 404, "No such draft.", { hint: "x" }));
    const r = await (await connect()).callTool({ name: "get_store_draft", arguments: { draft_id: "d1" } });
    expect(r.isError).toBe(true);
    expect(payload(r)).toEqual({ error: "not_found", message: "No such draft.", details: { hint: "x" } });
  });

  it("invalid input from the service's own validation → invalid_input (the SDK does not pre-validate)", async () => {
    const client = await connect();
    const r = await client.callTool({ name: "confirm_store_draft", arguments: { draft_id: "d1", revision: "two" } });
    expect(r.isError).toBe(true);
    const p = payload(r);
    expect(p.error).toBe("invalid_input");
    expect(String(p.message)).toContain("revision");
  });

  it("ZodError → invalid_input", () => {
    const zerr = z.object({ a: z.string() }).safeParse({ a: 1 }).error as ZodError;
    const r = toolError(zerr, { tool: "t" });
    expect(payload(r).error).toBe("invalid_input");
  });

  it("anything else → internal_error with a fixed message, logged by name only", async () => {
    const secret = "+919999912345 brownie";
    h.get.mockRejectedValueOnce(new TypeError(secret));
    const r = await (await connect()).callTool({ name: "get_store_draft", arguments: { draft_id: "d1" } });
    expect(r.isError).toBe(true);
    expect(payload(r)).toEqual({ error: "internal_error", message: INTERNAL_ERROR_MESSAGE });
    expect(JSON.stringify(h.logged)).toContain("TypeError");
    expect(JSON.stringify(h.logged)).not.toContain(secret);
    expect(JSON.stringify(r)).not.toContain(secret);
  });

  it("an unknown tool is a protocol error", async () => {
    await expect((await connect()).callTool({ name: "approve_store_draft", arguments: {} })).rejects.toThrow(/Unknown tool/);
  });
});

// ─── HTTP route ─────────────────────────────────────────────────────

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost:3000/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
  });
}

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
};

/** A Request whose body throws if anything reads it. */
function untouchableBody(headers: Record<string, string>): Request {
  const req = post({}, headers);
  const boom = () => {
    throw new Error("body was read");
  };
  Object.defineProperty(req, "body", { get: boom });
  for (const m of ["json", "text", "arrayBuffer", "formData", "blob"]) Object.defineProperty(req, m, { value: boom });
  return req;
}

describe("HTTP route", () => {
  it("401 with WWW-Authenticate and no body read when the key is missing", async () => {
    const { UNAUTHORIZED_MESSAGE } = await vi.importActual<typeof import("@/lib/store-builder/auth-server")>(
      "@/lib/store-builder/auth-server",
    );
    h.auth.mockRejectedValueOnce(new StoreBuilderError("unauthorized", 401, UNAUTHORIZED_MESSAGE));
    const res = await handleMcpHttpRequest(untouchableBody({}));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer /);
    const json = await res.json();
    expect(json.jsonrpc).toBe("2.0");
    expect(json.error.data.error).toBe("unauthorized");
    expect(h.auth).toHaveBeenCalledWith(null);
  });

  it("the real authenticateBearer refuses a missing or malformed key before touching the database", async () => {
    const real = await vi.importActual<typeof import("@/lib/store-builder/auth-server")>("@/lib/store-builder/auth-server");
    h.auth.mockImplementation(real.authenticateBearer);
    for (const headers of [{}, { authorization: "Bearer nope" }, { authorization: "Basic abc" }] as Record<string, string>[]) {
      const res = await handleMcpHttpRequest(untouchableBody(headers));
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toBeTruthy();
    }
  });

  it("429 with Retry-After when the key is over its limit", async () => {
    h.auth.mockRejectedValueOnce(new StoreBuilderError("rate_limited", 429, "Too many calls.", { retryAfterSec: 17 }));
    const res = await handleMcpHttpRequest(untouchableBody({ authorization: "Bearer awzk_x" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("17");
  });

  it("refuses any Origin when MCP_ALLOWED_ORIGINS is unset, before auth", async () => {
    const res = await handleMcpHttpRequest(untouchableBody({ origin: "https://evil.example", authorization: "Bearer awzk_x" }));
    expect(res.status).toBe(403);
    expect((await res.json()).error.data.error).toBe("origin_not_allowed");
    expect(h.auth).not.toHaveBeenCalled();
  });

  it("allows only listed origins", async () => {
    process.env.MCP_ALLOWED_ORIGINS = "https://agent.example.com/, https://other.example";
    h.auth.mockResolvedValue(caller);
    expect((await handleMcpHttpRequest(post(initialize, { origin: "https://evil.example" }))).status).toBe(403);
    const ok = await handleMcpHttpRequest(post(initialize, { origin: "https://AGENT.example.com" }));
    expect(ok.status).toBe(200);
  });

  it("401 for GET, DELETE and PUT without a key; 405 with one", async () => {
    const real = await vi.importActual<typeof import("@/lib/store-builder/auth-server")>("@/lib/store-builder/auth-server");
    h.auth.mockImplementation(real.authenticateBearer);
    const route = await import("@/app/api/mcp/route");
    const req = (method: string, headers: Record<string, string> = {}) =>
      new Request("http://localhost:3000/api/mcp", { method, headers });
    for (const method of ["GET", "DELETE", "PUT"]) {
      expect((await handleMcpHttpRequest(req(method))).status).toBe(401);
    }
    expect((await route.GET(req("GET"))).status).toBe(401);
    expect((await route.DELETE(req("DELETE"))).status).toBe(401);

    h.auth.mockReset();
    h.auth.mockResolvedValue(caller);
    for (const method of ["GET", "DELETE", "PUT"]) {
      const res = await handleMcpHttpRequest(req(method, { authorization: "Bearer awzk_x" }));
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
    expect((await route.GET(req("GET", { authorization: "Bearer awzk_x" }))).status).toBe(405);
    expect(route.runtime).toBe("nodejs");
    expect(route.dynamic).toBe("force-dynamic");
    expect(route.maxDuration).toBe(120);
  });

  it("413 for a declared body over Vercel's limit, before auth", async () => {
    const res = await handleMcpHttpRequest(
      untouchableBody({ "content-length": String(MCP_MAX_REQUEST_BYTES + 1), authorization: "Bearer awzk_x" }),
    );
    expect(res.status).toBe(413);
    expect(h.auth).not.toHaveBeenCalled();
  });

  it("413 for an undeclared oversize body", async () => {
    h.auth.mockResolvedValue(caller);
    const big = { ...initialize, params: { ...initialize.params, pad: "x".repeat(MCP_MAX_REQUEST_BYTES + 10) } };
    const res = await handleMcpHttpRequest(post(big));
    expect(res.status).toBe(413);
  });

  it("an authenticated stateless request: initialize, then tools/list on a fresh request, JSON responses, no session", async () => {
    h.auth.mockResolvedValue(caller);
    const init = await handleMcpHttpRequest(post(initialize, { authorization: "Bearer awzk_x" }));
    expect(init.status).toBe(200);
    expect(init.headers.get("mcp-session-id")).toBeNull();
    const initJson = await init.json();
    expect(initJson.result.serverInfo.name).toBe("awaazdo-store-builder");
    expect(initJson.result.capabilities.tools).toBeDefined();

    const list = await handleMcpHttpRequest(
      post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, { authorization: "Bearer awzk_x", "mcp-protocol-version": "2025-06-18" }),
    );
    expect(list.status).toBe(200);
    const listJson = await list.json();
    expect(listJson.result.tools).toHaveLength(EXPECTED_TOOLS.length);
  });
});
