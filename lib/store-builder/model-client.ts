/**
 * The real ModelClient over lib/anthropic.ts's SDK client. Server only.
 *
 *  - Model: args.model ?? STORE_BUILDER_EXTRACT_MODEL ?? ANTHROPIC_FALLBACK_MODEL (read per call).
 *  - Forced tool use: tool_choice { type: "tool" }. Models that reject forced tool choice
 *    (Claude Opus 5.5, Sonnet 5.5, Fable/Mythos 5.1+) get tool_choice "auto" plus an explicit
 *    instruction to call the tool; a reply without the tool call is an error either way.
 *  - Images go as base64 blocks, before the text (Anthropic's recommended order is the caller's job).
 *  - 45 s per attempt, one retry (SDK maxRetries: 1). SDK / timeout errors become
 *    StoreBuilderError("model_unavailable", 503) with a message the agent can act on.
 *  - Nothing about the content is logged: only the error class name and HTTP status.
 *
 * The tool input comes back as `unknown`; callers re-validate it (model output is never trusted).
 */
import Anthropic from "@anthropic-ai/sdk";

import { ANTHROPIC_FALLBACK_MODEL, anthropicSonnet } from "@/lib/anthropic";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { StoreBuilderError } from "@/lib/store-builder/errors";
import type { ModelClient, ModelContentBlock } from "@/lib/store-builder/types";

export const STORE_BUILDER_MODEL_TIMEOUT_MS = 45_000;
const DEFAULT_MAX_TOKENS = 8_192;

/** Models that answer 400 to tool_choice "tool"/"any" (see the Claude API docs). */
const NO_FORCED_TOOL_CHOICE = [/^claude-opus-5-5/, /^claude-sonnet-5-5/, /^claude-fable-5-[1-9]/, /^claude-mythos-5-[1-9]/];

export function supportsForcedToolChoice(model: string): boolean {
  const id = model.replace(/^(?:global\.|us\.|eu\.)?anthropic\./, "");
  return !NO_FORCED_TOOL_CHOICE.some((re) => re.test(id));
}

export function storeBuilderModel(): string {
  return process.env.STORE_BUILDER_EXTRACT_MODEL?.trim() || ANTHROPIC_FALLBACK_MODEL;
}

function unavailable(message: string): StoreBuilderError {
  return new StoreBuilderError("model_unavailable", 503, message);
}

function toSdkContent(blocks: ModelContentBlock[]): Anthropic.ContentBlockParam[] {
  return blocks.map((b) =>
    b.type === "image"
      ? { type: "image", source: { type: "base64", media_type: b.mime, data: b.base64 } }
      : { type: "text", text: b.text },
  );
}

/** SDK / network error → an actionable StoreBuilderError. Logs class + status only. */
export function mapModelError(e: unknown): StoreBuilderError {
  if (e instanceof StoreBuilderError) return e;
  const status = e instanceof Anthropic.APIError ? e.status : undefined;
  logger.warn({ event: "store_builder_model_error", error: e instanceof Error ? e.constructor.name : "unknown", status });
  if (e instanceof Anthropic.APIConnectionTimeoutError) {
    return unavailable("The extraction model timed out. Retry in a minute, or send fewer images (or less text) per call.");
  }
  if (e instanceof Anthropic.APIConnectionError) {
    return unavailable("The extraction model could not be reached. Retry in a minute.");
  }
  if (e instanceof Anthropic.RateLimitError) {
    return unavailable("The extraction model is busy (rate limited). Retry in a minute.");
  }
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return unavailable("The extraction model is not available on this server (credentials rejected). This is not a problem with your input; send the details as a structured patch, or try later.");
  }
  if (e instanceof Anthropic.BadRequestError) {
    return new StoreBuilderError(
      "invalid_input",
      400,
      "The extraction model rejected this request (often an image it cannot read, or too much input). Remove or replace the image, send less text, or send the details as a structured patch.",
    );
  }
  if (e instanceof Anthropic.APIError) {
    return unavailable("The extraction model returned an error. Retry in a minute.");
  }
  return unavailable("The extraction model failed unexpectedly. Retry in a minute.");
}

export function anthropicModelClient(opts: { client?: Anthropic; timeoutMs?: number } = {}): ModelClient {
  return {
    async callTool({ system, content, tool, model, maxTokens }) {
      if (!opts.client && !env.ANTHROPIC_API_KEY) {
        throw unavailable("The extraction model is not configured on this server (ANTHROPIC_API_KEY is unset). Send the store details as a structured patch instead.");
      }
      const client = opts.client ?? anthropicSonnet;
      const modelId = model ?? storeBuilderModel();
      const forced = supportsForcedToolChoice(modelId);
      let message: Anthropic.Message;
      try {
        message = await client.messages.create(
          {
            model: modelId,
            max_tokens: maxTokens ?? DEFAULT_MAX_TOKENS,
            system: forced ? system : `${system}\n\nRespond only by calling the ${tool.name} tool, exactly once.`,
            tools: [{ name: tool.name, description: tool.description, input_schema: tool.input_schema as Anthropic.Tool.InputSchema }],
            tool_choice: forced
              ? { type: "tool", name: tool.name, disable_parallel_tool_use: true }
              : { type: "auto", disable_parallel_tool_use: true },
            messages: [{ role: "user", content: toSdkContent(content) }],
          },
          { timeout: opts.timeoutMs ?? STORE_BUILDER_MODEL_TIMEOUT_MS, maxRetries: 1 },
        );
      } catch (e) {
        throw mapModelError(e);
      }
      if (message.stop_reason === "refusal") {
        throw new StoreBuilderError("invalid_input", 400, "The model declined to process this input. Send the store details as text or as a structured patch.");
      }
      const block = message.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use" && b.name === tool.name);
      if (!block) {
        if (message.stop_reason === "max_tokens") {
          throw unavailable("The model's answer was too long and got cut off. Send fewer images or split the text across calls.");
        }
        throw unavailable("The model did not return structured details. Retry, or send the details as a structured patch.");
      }
      if (message.stop_reason === "max_tokens") {
        throw unavailable("The model's answer was too long and got cut off. Send fewer images or split the text across calls.");
      }
      return block.input;
    },
  };
}
