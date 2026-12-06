/**
 * Store-builder MCP over Streamable HTTP (app/api/mcp/route.ts), stateless: a fresh server
 * and transport per request, no session id, JSON responses.
 *
 * Order of checks on every request, all before the body is read:
 *  1. method: POST only (GET/DELETE → 405; there are no sessions or server-sent streams);
 *  2. Origin: a request carrying an Origin header is refused unless it is in MCP_ALLOWED_ORIGINS
 *     (unset = refuse every Origin). MCP clients send none; browsers always do, so this stops
 *     DNS-rebinding and cross-site requests;
 *  3. per-IP rate limit (bounds key guessing; keys are 256-bit random anyway);
 *  4. Content-Length over Vercel's 4.5 MB request limit → 413 (the transport also stops reading there);
 *  5. Bearer API key or OAuth access token (authenticateBearer: identical 401 for missing / wrong /
 *     expired / revoked; per-key 429). The 401 names our protected-resource metadata in
 *     WWW-Authenticate, which is how claude.ai and ChatGPT discover the OAuth server (RFC 9728).
 *
 * Never logs the key, the Authorization header or the body.
 */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { getClientIp, makeLimiter } from "@/lib/ratelimit";
import { authenticateBearer } from "@/lib/store-builder/auth-server";
import { StoreBuilderError } from "@/lib/store-builder/errors";
import { defaultMcpLog, type McpLog } from "@/lib/store-builder/mcp/errors";
import { OAUTH_SCOPES, protectedResourceMetadataUrl } from "@/lib/store-builder/oauth/config";
import { createStoreBuilderMcpServer } from "@/lib/store-builder/mcp/server";
import { MCP_MAX_REQUEST_BYTES } from "@/lib/store-builder/mcp/tools";
import type { ServiceDeps } from "@/lib/store-builder/service";

/** Per client IP, before authentication. Above the per-key limit (60/min) so one busy agent is never cut off here. */
export const mcpIpRateLimit = makeLimiter({ name: "mcp-ip", windowMs: 60_000, max: 120 });

/**
 * The 401 challenge: where the protected-resource metadata is and which scope to ask for, plus
 * error="invalid_token" when a credential was sent (so a client refreshes or reconnects).
 */
export function wwwAuthenticate(tokenSent: boolean): string {
  const parts = [
    `Bearer resource_metadata="${protectedResourceMetadataUrl()}"`,
    `scope="${OAUTH_SCOPES.join(" ")}"`,
  ];
  if (tokenSent) parts.push('error="invalid_token"');
  return parts.join(", ");
}

/** JSON-RPC "server error" range codes for transport-level refusals. */
const RPC_UNAUTHORIZED = -32001;
const RPC_REFUSED = -32000;

function rpcError(
  status: number,
  code: number,
  message: string,
  data: Record<string, unknown>,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code, message, data } }), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

function normaliseOrigin(o: string): string {
  return o.trim().replace(/\/+$/, "").toLowerCase();
}

/** MCP_ALLOWED_ORIGINS: comma-separated exact origins ("https://app.example.com"). Read per request. */
export function allowedOrigins(): Set<string> {
  const raw = process.env.MCP_ALLOWED_ORIGINS ?? "";
  return new Set(raw.split(",").map(normaliseOrigin).filter((o) => o.length > 0));
}

export function originAllowed(origin: string | null): boolean {
  if (origin === null) return true;
  return allowedOrigins().has(normaliseOrigin(origin));
}

export type McpHttpOptions = {
  deps?: ServiceDeps;
  log?: McpLog;
};

export function methodNotAllowed(): Response {
  return rpcError(405, RPC_REFUSED, "Method not allowed. This MCP endpoint is stateless: send JSON-RPC with POST.", { error: "method_not_allowed" }, {
    Allow: "POST",
  });
}

export async function handleMcpHttpRequest(req: Request, opts: McpHttpOptions = {}): Promise<Response> {
  const log = opts.log ?? defaultMcpLog;
  if (req.method !== "POST") return methodNotAllowed();

  if (!originAllowed(req.headers.get("origin"))) {
    return rpcError(403, RPC_REFUSED, "Requests from a browser origin are not accepted here. Call this endpoint from an MCP client.", {
      error: "origin_not_allowed",
    });
  }

  const ipLimit = await mcpIpRateLimit.check(getClientIp(req));
  if (!ipLimit.ok) {
    const retryAfterSec = Math.max(1, Math.ceil((ipLimit.resetAt - Date.now()) / 1000));
    return rpcError(429, RPC_REFUSED, `Too many requests from this address. Wait ${retryAfterSec} s and try again.`, {
      error: "rate_limited",
      retryAfterSec,
    }, { "Retry-After": String(retryAfterSec) });
  }

  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MCP_MAX_REQUEST_BYTES) {
    return rpcError(413, RPC_REFUSED, tooLargeMessage(), { error: "request_too_large", maxBytes: MCP_MAX_REQUEST_BYTES });
  }

  let caller;
  try {
    caller = await authenticateBearer(req.headers.get("authorization"));
  } catch (err) {
    if (err instanceof StoreBuilderError) {
      if (err.status === 401) {
        const tokenSent = err.details?.tokenSent === true;
        return rpcError(401, RPC_UNAUTHORIZED, err.message, { error: err.code }, { "WWW-Authenticate": wwwAuthenticate(tokenSent) });
      }
      const retryAfterSec = typeof err.details?.retryAfterSec === "number" ? err.details.retryAfterSec : null;
      return rpcError(
        err.status,
        RPC_REFUSED,
        err.message,
        { error: err.code, ...(retryAfterSec !== null ? { retryAfterSec } : {}) },
        retryAfterSec !== null ? { "Retry-After": String(retryAfterSec) } : {},
      );
    }
    log("store_builder_mcp_auth_failed", { error: err instanceof Error ? err.name : typeof err });
    return rpcError(500, -32603, "Internal server error", { error: "internal_error" });
  }

  const server = createStoreBuilderMcpServer(caller, opts.deps, { log });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    maxRequestBodySize: MCP_MAX_REQUEST_BYTES,
  });
  try {
    await server.connect(transport);
    const res = await transport.handleRequest(req);
    if (res.status === 413) {
      return rpcError(413, RPC_REFUSED, tooLargeMessage(), { error: "request_too_large", maxBytes: MCP_MAX_REQUEST_BYTES });
    }
    return res;
  } catch (err) {
    log("store_builder_mcp_transport_failed", { error: err instanceof Error ? err.name : typeof err });
    return rpcError(500, -32603, "Internal server error", { error: "internal_error" });
  } finally {
    // JSON mode: the response is complete once handleRequest resolves, so nothing is cut off here.
    await server.close().catch(() => undefined);
  }
}

function tooLargeMessage(): string {
  const mb = MCP_MAX_REQUEST_BYTES / (1024 * 1024);
  return `Request larger than ${mb} MB. Send images as https URLs, or one small base64 image per call.`;
}
