/**
 * Errors an agent can act on: a stable `code`, an HTTP-ish `status`, and a `message`
 * that says what failed and what to change. Never a stack trace, never another
 * tenant's data. Adapters (MCP, chat, HTTP) render these as-is.
 */
export class StoreBuilderError extends Error {
  constructor(
    readonly code: StoreBuilderErrorCode,
    readonly status: number,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "StoreBuilderError";
  }
}

export type StoreBuilderErrorCode =
  | "unauthorized" // missing / wrong / revoked key
  | "forbidden_scope"
  | "not_found" // unknown draft OR someone else's (never 403: don't leak existence)
  | "invalid_input"
  | "image_rejected"
  | "nothing_to_extract"
  | "draft_closed" // committed, discarded or expired
  | "revision_mismatch"
  | "approval_required"
  | "rate_limited"
  | "quota_exceeded"
  | "model_unavailable"
  | "demo_store_failed"
  | "not_configured"; // a server env var is missing (operator fix, not the agent's)

export const sbError = {
  notFound: () =>
    new StoreBuilderError("not_found", 404, "No such draft for this account. Call list_store_drafts to see your drafts."),
  closed: (status: string) =>
    new StoreBuilderError("draft_closed", 409, `This draft is ${status} and cannot change. Start a new one with create_store_draft.`),
  invalid: (message: string, details?: Record<string, unknown>) =>
    new StoreBuilderError("invalid_input", 400, message, details),
};
