import { describe, expect, it } from "vitest";

import { verifyTurnstile } from "@/lib/turnstile";

const REAL = "0x4AAAAAAAtest-secret-value";
const TEST_PASS = "1x0000000000000000000000000000000AA";

function answer(json: unknown, status = 200) {
  const sent: URLSearchParams[] = [];
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    sent.push(init?.body as URLSearchParams);
    return new Response(JSON.stringify(json), { status });
  }) as typeof fetch;
  return { fetchImpl, sent };
}

const opts = (fetchImpl: typeof fetch, secret = REAL) => ({ action: "try_store", fetchImpl, secret });

describe("verifyTurnstile", () => {
  it("refuses to run without a secret", async () => {
    const { fetchImpl, sent } = answer({ success: true });
    expect(await verifyTurnstile("t", "1.2.3.4", { action: "try_store", fetchImpl, secret: "" })).toBe("not_configured");
    expect(sent).toHaveLength(0);
  });

  it("passes a real token for our action on our host", async () => {
    const { fetchImpl, sent } = answer({ success: true, action: "try_store", hostname: "awaazdo.store" });
    expect(await verifyTurnstile("tok", "1.2.3.4", opts(fetchImpl))).toBe("ok");
    expect(sent[0].get("response")).toBe("tok");
    expect(sent[0].get("remoteip")).toBe("1.2.3.4");
  });

  it("leaves out an unknown IP", async () => {
    const { fetchImpl, sent } = answer({ success: true, action: "try_store", hostname: "www.awaazdo.store" });
    expect(await verifyTurnstile("tok", "unknown", opts(fetchImpl))).toBe("ok");
    expect(sent[0].has("remoteip")).toBe(false);
  });

  it("fails a token made for another action or on another host", async () => {
    for (const json of [
      { success: true, action: "login", hostname: "awaazdo.store" },
      { success: true, action: "try_store", hostname: "evil.example" },
      { success: true, action: "try_store" },
      { success: true, hostname: "awaazdo.store" },
    ]) {
      expect(await verifyTurnstile("tok", null, opts(answer(json).fetchImpl))).toBe("failed");
    }
  });

  it("fails a bad, spent or expired token", async () => {
    for (const code of ["invalid-input-response", "timeout-or-duplicate"]) {
      const { fetchImpl } = answer({ success: false, "error-codes": [code] });
      expect(await verifyTurnstile("tok", null, opts(fetchImpl))).toBe("failed");
    }
  });

  it("says misconfigured, not failed, when Cloudflare refuses our secret", async () => {
    for (const code of ["invalid-input-secret", "missing-input-secret"]) {
      const { fetchImpl } = answer({ success: false, "error-codes": [code] });
      expect(await verifyTurnstile("tok", null, opts(fetchImpl))).toBe("misconfigured");
    }
  });

  it("skips the action and host checks for Cloudflare's test secret only", async () => {
    const bare = { success: true, action: "", hostname: "example.com" };
    expect(await verifyTurnstile("tok", null, opts(answer(bare).fetchImpl, TEST_PASS))).toBe("ok");
    expect(await verifyTurnstile("tok", null, opts(answer(bare).fetchImpl))).toBe("failed");
  });

  it("is unavailable when Cloudflare can't be reached", async () => {
    expect(await verifyTurnstile("tok", null, opts(answer({}, 500).fetchImpl))).toBe("unavailable");
    const down = (async () => {
      throw new Error("network");
    }) as typeof fetch;
    expect(await verifyTurnstile("tok", null, opts(down))).toBe("unavailable");
  });
});
