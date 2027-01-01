/**
 * POST /api/ai/command — handler test with auth, the reads, rate limit, usage
 * guard and the Anthropic clients mocked. No DB, no network.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  auth: true,
  locked: false,
  limited: false,
  apiKey: "test-key" as string | null,
  loadVoiceFacts: vi.fn(),
  loadBuyerNames: vi.fn(),
  propose: vi.fn(),
  proposeEntry: vi.fn(),
  haikuCreate: vi.fn(),
  sonnetCreate: vi.fn(),
  reserve: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  env: {},
  requireEnv: (key: string) => {
    if (h.apiKey) return h.apiKey;
    throw new Error(`Required environment variable ${key} is not configured`);
  },
}));
vi.mock("@/lib/rbac", () => {
  class AuthError extends Error {
    constructor(
      public status: number,
      message: string,
    ) {
      super(message);
    }
  }
  return {
    AuthError,
    requireActiveBilling: () => {
      if (h.locked) throw new AuthError(402, "billing_locked");
    },
    requireVendorRole: async () => {
      if (!h.auth) throw new AuthError(401, "Unauthorized");
      return {
        vendor: { id: "v_1", plan: "STARTER", stallType: "CLOUD_KITCHEN" },
        staff: { role: "OWNER" },
        setVendorCookie: null,
      };
    },
  };
});
vi.mock("@/lib/voice-command-server", () => ({
  loadVoiceFacts: h.loadVoiceFacts,
  loadBuyerNames: h.loadBuyerNames,
  proposeVoiceAction: h.propose,
}));
vi.mock("@/lib/voice-entry-server", () => ({ proposeVoiceEntry: h.proposeEntry }));
vi.mock("@/lib/ratelimit", () => {
  const limiter = { check: async () => ({ ok: !h.limited }) };
  return {
    getAiLimiterForPlan: () => ({ minute: limiter, burst: limiter }),
    tooManyRequests: () => new Response("{}", { status: 429 }),
  };
});
vi.mock("@/lib/ai-usage-guard", () => ({ reserveAnthropicTokens: h.reserve }));
vi.mock("@/lib/logger", () => ({ logger: { info: h.info } }));
vi.mock("@/lib/anthropic", () => ({
  ANTHROPIC_PRIMARY_MODEL: "haiku",
  ANTHROPIC_FALLBACK_MODEL: "sonnet",
  anthropicHaiku: { messages: { create: h.haikuCreate } },
  anthropicSonnet: { messages: { create: h.sonnetCreate } },
}));

import { POST } from "@/app/api/ai/command/route";

function post(body: unknown) {
  return POST(new NextRequest("http://localhost/api/ai/command", { method: "POST", body: JSON.stringify(body) }));
}
const PROPOSAL = {
  title: "Mark order 42 ready?",
  details: ["AWZ-20270101-0042 · Priya · ₹300"],
  label: "Yes, mark ready",
  done: "Done. Order 42 is updated.",
  action: { type: "order", orderId: "o1", dropId: null, step: "mark_ready" },
};
const tool = (input: unknown) => ({ content: [{ type: "tool_use", id: "t", name: "run_command", input }] });

beforeEach(() => {
  h.auth = true;
  h.locked = false;
  h.limited = false;
  h.apiKey = "test-key";
  h.loadVoiceFacts.mockReset().mockResolvedValue({ kind: "orders_today", count: 5, toAccept: 2 });
  h.loadBuyerNames.mockReset().mockResolvedValue(["Priya Sharma"]);
  h.propose.mockReset().mockResolvedValue({ text: PROPOSAL.title, screen: "orders", proposals: [PROPOSAL] });
  h.proposeEntry.mockReset().mockResolvedValue({ text: "Add an expense of ₹500?", screen: "expenses", proposals: [] });
  h.haikuCreate.mockReset().mockResolvedValue(tool({ command: "change", screen: "orders" }));
  h.sonnetCreate.mockReset().mockResolvedValue(tool({ command: "orders_waiting" }));
  h.reserve.mockReset().mockResolvedValue({ ok: true });
  h.info.mockReset();
});

describe("POST /api/ai/command", () => {
  it("answers a known phrase and a tapped question with no model call, even in a locked store", async () => {
    h.locked = true;
    for (const body of [{ transcript: "how many orders today" }, { ask: "orders_today" }]) {
      const res = await post(body);
      expect(res.status).toBe(200);
      expect((await res.json()).data.text).toBe("5 online orders today. 2 to accept.");
      expect(h.loadVoiceFacts).toHaveBeenLastCalledWith("v_1", { kind: "orders_today" }, expect.any(Date));
    }
    expect(h.haikuCreate).not.toHaveBeenCalled();
    expect(h.loadBuyerNames).not.toHaveBeenCalled();
  });

  it("routes other speech through Claude without the buyer's name, and changes nothing", async () => {
    const res = await post({ transcript: "Priya ka order paid mark karo", lang: "hi-IN" });
    const { data } = await res.json();
    expect(data).toMatchObject({ kind: "not_yet", go: false, link: { href: "/orders" }, lang: "hi-IN" });
    expect(JSON.stringify(h.haikuCreate.mock.calls)).not.toContain("Priya");
    expect(h.loadVoiceFacts).not.toHaveBeenCalled();
  });

  it("answers a spoken change with a proposal to confirm, with no model call for a known phrase", async () => {
    h.locked = true; // finishing an order is never behind billing
    const { data } = await (await post({ transcript: "order 42 is ready" })).json();
    expect(data).toMatchObject({
      kind: "order_step",
      text: "Mark order 42 ready?",
      speech: "Mark order 42 ready? Tap yes to confirm.",
      go: false,
      proposals: [PROPOSAL],
    });
    expect(h.propose).toHaveBeenCalledTimes(1);
    expect(h.propose).toHaveBeenCalledWith("v_1", { kind: "order_step", step: "mark_ready", number: 42 }, "en-IN", expect.anything());
    expect(h.haikuCreate).not.toHaveBeenCalled();
    expect(JSON.stringify(h.info.mock.calls)).not.toMatch(/priya|42|o1/i);
  });

  it("asks Claude when a phrase names something that isn't exactly an item", async () => {
    const answer = { text: "Mark Samosa sold out?", screen: "menu", proposals: [] };
    h.propose.mockResolvedValueOnce(null).mockResolvedValueOnce(answer);
    h.haikuCreate.mockResolvedValue(tool({ command: "item_sold_out", item: "samose", item_latin: "samose" }));
    const { data } = await (await post({ transcript: "samose khatam" })).json();
    expect(data).toMatchObject({ kind: "item_change", text: "Mark Samosa sold out?", link: { href: "/menu" } });
    expect(h.propose.mock.calls[0]![3]).toMatchObject({ exactItemOnly: true });
    expect(h.propose.mock.calls[1]![3]).not.toHaveProperty("exactItemOnly");
  });

  it("passes the role on with an entry, and logs neither the amount nor what it was for", async () => {
    const { data } = await (await post({ transcript: "spent 500 on gas" })).json();
    expect(data).toMatchObject({ kind: "expense", text: "Add an expense of ₹500?", link: { href: "/analytics?tab=profit" } });
    expect(h.proposeEntry).toHaveBeenCalledWith(
      expect.objectContaining({ role: "OWNER", vendor: expect.objectContaining({ id: "v_1" }) }),
      expect.objectContaining({ kind: "expense", amountPaise: 50_000 }),
      "en-IN",
      expect.objectContaining({ exactNameOnly: true }),
    );
    expect(h.haikuCreate).not.toHaveBeenCalled();
    expect(JSON.stringify(h.info.mock.calls)).not.toMatch(/500|gas|50000/);
  });

  it("never logs the transcript", async () => {
    await post({ transcript: "Priya ka order paid mark karo" });
    expect(h.info).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.info.mock.calls)).not.toMatch(/priya|karo/i);
  });

  it("falls back to Sonnet when Haiku throws, and to the buttons when both do", async () => {
    h.haikuCreate.mockRejectedValue(new Error("down"));
    h.loadVoiceFacts.mockResolvedValue({ kind: "orders_waiting", toAccept: 1, toMake: 2, toHandOver: 3 });
    expect((await (await post({ transcript: "so what is left for me" })).json()).data.kind).toBe("orders_waiting");

    vi.spyOn(console, "error").mockImplementation(() => {});
    h.sonnetCreate.mockRejectedValue(new Error("down"));
    const res = await post({ transcript: "so what is left for me" });
    expect(res.status).toBe(500);
    expect((await res.json()).fallback).toBe("tap");
  });

  it("refuses: signed out 401, limited 429, locked 402 before any AI spend, no key 503, over cap 402, bad body 400", async () => {
    const free = { transcript: "so what is left for me" };
    h.auth = false;
    expect((await post(free)).status).toBe(401);
    h.auth = true;
    h.limited = true;
    expect((await post(free)).status).toBe(429);
    h.limited = false;
    h.locked = true;
    expect((await post(free)).status).toBe(402);
    h.locked = false;
    h.apiKey = null;
    expect((await post(free)).status).toBe(503);
    h.apiKey = "k";
    h.reserve.mockResolvedValue({ ok: false, code: "x", message: "cap" });
    expect((await post(free)).status).toBe(402);
    expect((await post({ transcript: "" })).status).toBe(400);
    expect((await post({ ask: "refund_all" })).status).toBe(400);
    expect(h.haikuCreate).not.toHaveBeenCalled();
  });
});
