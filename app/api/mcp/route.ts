/**
 * Store-builder MCP endpoint (Streamable HTTP, stateless). Remote agents call it with
 * "Authorization: Bearer awzk_…" (a key from admin → Agent API keys).
 *
 * All checks (method, Origin, per-IP limit, size cap, API key) run in
 * lib/store-builder/mcp/http.ts before the body is read. Middleware lets /api/* through
 * (lib/auth.config.ts), so a missing key is a JSON 401, never a sign-in redirect.
 */
import { handleMcpHttpRequest, methodNotAllowed } from "@/lib/store-builder/mcp/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Image readings can take ~45 s per model attempt, with one retry. */
export const maxDuration = 120;

export async function POST(req: Request): Promise<Response> {
  return handleMcpHttpRequest(req);
}

export async function GET(): Promise<Response> {
  return methodNotAllowed();
}

export async function DELETE(): Promise<Response> {
  return methodNotAllowed();
}
