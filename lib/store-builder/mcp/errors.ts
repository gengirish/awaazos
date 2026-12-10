/**
 * Store-builder MCP: turning an operation's outcome into a tool result.
 *
 * Success → the JSON as text content plus structuredContent. Failure → `isError: true`
 * with JSON `{ error, message, details? }`:
 *  - StoreBuilderError → its code and its message (the message says what to change);
 *  - ZodError → invalid_input with the paths and messages (never the values);
 *  - anything else → internal_error with a fixed message, logged server-side by name only.
 *
 * Nothing here logs inputs, images, phones, keys or draft contents.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ZodError } from "zod";

import { logger } from "@/lib/logger";
import { StoreBuilderError } from "@/lib/store-builder/errors";

export const INTERNAL_ERROR_MESSAGE =
  "Something went wrong on our side. Try again; if it keeps failing, tell the user.";

/** Where adapter-level failures are logged. stdio passes a stderr logger (stdout carries the protocol). */
export type McpLog = (event: string, fields: Record<string, string | number | boolean | null>) => void;

export const defaultMcpLog: McpLog = (event, fields) => {
  logger.error({ event, ...fields });
};

export type ToolErrorPayload = {
  error: string;
  message: string;
  details?: Record<string, unknown>;
};

export function toolSuccess(result: unknown): CallToolResult {
  const structured =
    result !== null && typeof result === "object" && !Array.isArray(result) ? (result as Record<string, unknown>) : { result };
  return {
    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    structuredContent: structured,
  };
}

export function errorPayload(err: unknown): ToolErrorPayload | null {
  if (err instanceof StoreBuilderError) {
    return {
      error: err.code,
      message: err.message,
      ...(err.details && Object.keys(err.details).length > 0 ? { details: err.details } : {}),
    };
  }
  if (err instanceof ZodError) {
    const problems = err.issues.slice(0, 8).map((i) => `${i.path.join(".") || "(input)"}: ${i.message}`);
    return { error: "invalid_input", message: `Invalid input — ${problems.join("; ")}`, details: { problems } };
  }
  return null;
}

/** Any thrown value → an isError tool result. Unknown errors are logged (name only) and masked. */
export function toolError(err: unknown, ctx: { tool: string; log?: McpLog }): CallToolResult {
  let payload = errorPayload(err);
  if (!payload) {
    (ctx.log ?? defaultMcpLog)("store_builder_mcp_tool_failed", {
      tool: ctx.tool,
      error: err instanceof Error ? err.name : typeof err,
      code: errorCode(err),
    });
    payload = { error: "internal_error", message: INTERNAL_ERROR_MESSAGE };
  }
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload as unknown as Record<string, unknown>,
    isError: true,
  };
}

/** A Prisma-style error code ("P2002") when present: safe to log, carries no data. */
function errorCode(err: unknown): string | null {
  if (err && typeof err === "object" && "code" in err) {
    const code = (err as { code: unknown }).code;
    if (typeof code === "string" && /^[A-Z0-9_]{1,20}$/.test(code)) return code;
  }
  return null;
}
