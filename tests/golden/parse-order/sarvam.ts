/**
 * Sarvam chat (V2) as a parse-order provider, for the golden harness only.
 * Nothing in production calls this.
 *
 * It sends exactly what Claude gets: the production system prompt
 * (`ORDER_PARSE_SYSTEM`), the same `stableMenuJson()` menu block, the same
 * transcript line, and the `add_items` tool translated to OpenAI-style
 * function calling, forced with a named `tool_choice`. The arguments are
 * validated with the production `addItemsResultSchema`, so a pass here
 * means the same thing as a pass for Claude.
 *
 * Only the transcript and the menu leave the process (PII rule unchanged).
 *
 * Env: SARVAM_API_KEY (required), GOLDEN_SARVAM_MODEL (default sarvam-105b),
 * GOLDEN_SARVAM_REASONING (default "none": the voice latency budget is ~3 s
 * p95 and Claude runs without extended thinking too; "low" etc. to compare).
 */

import { SarvamAIClient, type SarvamAI } from "sarvamai";

import {
  ADD_ITEMS_TOOL,
  ORDER_PARSE_SYSTEM,
  addItemsResultSchema,
  stableMenuJson,
  type MenuItemForParse,
  type ParseOrderResult,
} from "@/lib/anthropic";

export const SARVAM_GOLDEN_MODEL = (process.env.GOLDEN_SARVAM_MODEL ||
  "sarvam-105b") as SarvamAI.V2ModelIds;

const SARVAM_GOLDEN_REASONING = (process.env.GOLDEN_SARVAM_REASONING ||
  "none") as SarvamAI.ReasoningEffort;

const ADD_ITEMS_FUNCTION: SarvamAI.ChatCompletionTool = {
  type: "function",
  function: {
    name: ADD_ITEMS_TOOL.name,
    description: ADD_ITEMS_TOOL.description,
    parameters: ADD_ITEMS_TOOL.input_schema as Record<string, unknown>,
  },
};

let client: SarvamAIClient | null = null;

function getClient(): SarvamAIClient {
  if (client) return client;
  const apiSubscriptionKey = process.env.SARVAM_API_KEY;
  if (!apiSubscriptionKey) {
    throw new Error("Required environment variable SARVAM_API_KEY is not configured");
  }
  client = new SarvamAIClient({ apiSubscriptionKey });
  return client;
}

export async function parseOrderWithSarvam(
  menuItems: MenuItemForParse[],
  transcript: string,
  lang: string,
): Promise<ParseOrderResult> {
  const response = await getClient().chat.completionsV2(
    {
      model: SARVAM_GOLDEN_MODEL,
      temperature: 0.1,
      // Reasoning tokens count toward max_tokens.
      max_tokens: SARVAM_GOLDEN_REASONING === "none" ? 1024 : 4096,
      reasoning_effort: SARVAM_GOLDEN_REASONING,
      tools: [ADD_ITEMS_FUNCTION],
      tool_choice: { type: "function", function: { name: ADD_ITEMS_TOOL.name } },
      parallel_tool_calls: false,
      messages: [
        { role: "system", content: ORDER_PARSE_SYSTEM },
        {
          role: "user",
          content: `Authoritative menu (JSON):\n${stableMenuJson(menuItems)}\n\nCustomer transcript (${lang}):\n${transcript}`,
        },
      ],
    },
    { timeoutInSeconds: 25, maxRetries: 1 },
  );

  const call = response.choices[0]?.message?.tool_calls?.find(
    (c) => c.function?.name === ADD_ITEMS_TOOL.name,
  );
  if (!call?.function?.arguments) {
    throw new Error("No add_items tool call in Sarvam response");
  }
  const rawInput: unknown = JSON.parse(call.function.arguments);
  const parsed = addItemsResultSchema.parse(rawInput);
  return {
    items: parsed.items,
    unmatched: parsed.unmatched,
    confidence: parsed.confidence,
    raw: rawInput,
  };
}
