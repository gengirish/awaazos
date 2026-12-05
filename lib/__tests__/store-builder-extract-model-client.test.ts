import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  requireEnv: (key: string): string => {
    const value = process.env[key];
    if (!value) throw new Error(`Required environment variable ${key} is not configured`);
    return value;
  },
  env: new Proxy({} as Record<string, string | undefined>, { get: (_t, key: string) => process.env[key] }),
}));

import { StoreBuilderError } from "@/lib/store-builder/errors";
import { anthropicModelClient, mapModelError, storeBuilderModel, supportsForcedToolChoice } from "@/lib/store-builder/model-client";

const tool = { name: "record_store_details", description: "d", input_schema: { type: "object", properties: {} } };

function sdk(reply: Partial<Anthropic.Message> | Error) {
  const create = vi.fn(async (..._args: unknown[]) => {
    if (reply instanceof Error) throw reply;
    return { content: [], stop_reason: "tool_use", ...reply } as Anthropic.Message;
  });
  return { client: { messages: { create } } as unknown as Anthropic, create };
}

describe("anthropicModelClient", () => {
  it("forces the tool, sends images as base64 before text, one retry, returns the tool input", async () => {
    const { client, create } = sdk({ content: [{ type: "tool_use", id: "t", name: "record_store_details", input: { ok: 1 } } as Anthropic.ToolUseBlock] });
    const out = await anthropicModelClient({ client }).callTool({
      system: "sys",
      content: [
        { type: "image", mime: "image/png", base64: "AAAA" },
        { type: "text", text: "hello" },
      ],
      tool,
      model: "claude-sonnet-4-6",
    });
    expect(out).toEqual({ ok: 1 });
    const [body, opts] = create.mock.calls[0]! as [Record<string, unknown>, Record<string, unknown>];
    expect(body.tool_choice).toEqual({ type: "tool", name: "record_store_details", disable_parallel_tool_use: true });
    expect(body.system).toBe("sys");
    expect((body.messages as { content: unknown[] }[])[0]!.content).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
      { type: "text", text: "hello" },
    ]);
    expect(opts).toMatchObject({ maxRetries: 1 });
    expect(body).not.toHaveProperty("temperature");
  });

  it("uses auto tool choice + an instruction on models that reject forced tool use", async () => {
    const { client, create } = sdk({ content: [{ type: "tool_use", id: "t", name: "record_store_details", input: {} } as Anthropic.ToolUseBlock] });
    await anthropicModelClient({ client }).callTool({ system: "sys", content: [{ type: "text", text: "x" }], tool, model: "claude-opus-5-5" });
    const body = create.mock.calls[0]![0] as Record<string, unknown>;
    expect(body.tool_choice).toEqual({ type: "auto", disable_parallel_tool_use: true });
    expect(body.system).toMatch(/calling the record_store_details tool/);
    expect(supportsForcedToolChoice("claude-haiku-4-5")).toBe(true);
    expect(supportsForcedToolChoice("claude-sonnet-5-5")).toBe(false);
  });

  it("model defaults to STORE_BUILDER_EXTRACT_MODEL, else the fallback model", () => {
    const prev = process.env.STORE_BUILDER_EXTRACT_MODEL;
    process.env.STORE_BUILDER_EXTRACT_MODEL = "claude-test-model";
    expect(storeBuilderModel()).toBe("claude-test-model");
    delete process.env.STORE_BUILDER_EXTRACT_MODEL;
    expect(storeBuilderModel()).toMatch(/^claude-/);
    if (prev !== undefined) process.env.STORE_BUILDER_EXTRACT_MODEL = prev;
  });

  it("no tool call, truncation and refusal become actionable errors", async () => {
    const run = (reply: Partial<Anthropic.Message>) =>
      anthropicModelClient({ client: sdk(reply).client }).callTool({ system: "s", content: [{ type: "text", text: "x" }], tool, model: "claude-sonnet-4-6" });
    await expect(run({ content: [{ type: "text", text: "hi", citations: null } as Anthropic.TextBlock], stop_reason: "end_turn" })).rejects.toMatchObject({ code: "model_unavailable", status: 503 });
    await expect(run({ content: [], stop_reason: "max_tokens" })).rejects.toThrow(/cut off/);
    await expect(run({ content: [], stop_reason: "refusal" })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("maps SDK errors to model_unavailable (or invalid_input for a 400)", async () => {
    const timeout = new Anthropic.APIConnectionTimeoutError();
    const e = await anthropicModelClient({ client: sdk(timeout).client })
      .callTool({ system: "s", content: [{ type: "text", text: "x" }], tool, model: "claude-sonnet-4-6" })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(StoreBuilderError);
    expect((e as StoreBuilderError).code).toBe("model_unavailable");
    expect((e as StoreBuilderError).message).toMatch(/timed out/);
    expect(mapModelError(new Anthropic.APIConnectionError({ message: "x" })).code).toBe("model_unavailable");
    expect(mapModelError(new Error("boom")).message).not.toContain("boom");
  });

  it("refuses up front without an API key", async () => {
    const prev = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    await expect(anthropicModelClient().callTool({ system: "s", content: [], tool })).rejects.toMatchObject({ code: "model_unavailable" });
    if (prev !== undefined) process.env.ANTHROPIC_API_KEY = prev;
  });
});
