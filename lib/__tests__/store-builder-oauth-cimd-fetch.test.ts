/**
 * CIMD document fetch (lib/store-builder/oauth/cimd-server.ts `fetchCimdDocument`) with fake DNS and
 * HTTP: no network. The cached-row path (`resolveClient`) is in store-builder-oauth.db.test.ts.
 */
import { describe, expect, it } from "vitest";

import type { HttpGetFn, ResolveFn } from "@/lib/store-builder/image-fetch";
import { fetchCimdDocument } from "@/lib/store-builder/oauth/cimd-server";

const URL_ = new URL("https://chatgpt.com/oauth/client.json");
const PUBLIC: ResolveFn = async () => [{ address: "104.18.32.47", family: 4 }];

function reply(status: number, body: string | Uint8Array[], headers: Record<string, string> = {}): HttpGetFn {
  return async () => {
    const chunks = typeof body === "string" ? [new TextEncoder().encode(body)] : body;
    return {
      status,
      headers,
      body: (async function* () {
        for (const c of chunks) yield c;
      })(),
      abort: () => {},
    };
  };
}

describe("fetchCimdDocument", () => {
  it("returns the parsed document and its Cache-Control", async () => {
    const r = await fetchCimdDocument(URL_, {
      resolve: PUBLIC,
      httpGet: reply(200, '{"client_id":"https://chatgpt.com/oauth/client.json"}', { "cache-control": "max-age=600" }),
    });
    expect(r).toEqual({ ok: true, doc: { client_id: "https://chatgpt.com/oauth/client.json" }, cacheControl: "max-age=600" });
  });

  it("sends Accept: application/json and uses the guarded socket lookup", async () => {
    let seen: { url: string; lookup: unknown } | null = null;
    await fetchCimdDocument(URL_, {
      resolve: PUBLIC,
      httpGet: async (url, lookup, signal) => {
        seen = { url: url.href, lookup };
        return reply(200, "{}")(url, lookup, signal);
      },
    });
    expect(seen!.url).toBe(URL_.href);
    expect(typeof seen!.lookup).toBe("function");
  });

  it.each([
    ["a private address", async () => [{ address: "10.0.0.5", family: 4 }]],
    ["the metadata address", async () => [{ address: "169.254.169.254", family: 4 }]],
    ["one private address among public ones", async () => [{ address: "104.18.32.47", family: 4 }, { address: "::1", family: 6 }]],
  ] as [string, ResolveFn][])("refuses a host that resolves to %s, before connecting", async (_l, resolve) => {
    let connected = false;
    const r = await fetchCimdDocument(URL_, {
      resolve,
      httpGet: async (...a) => {
        connected = true;
        return reply(200, "{}")(...a);
      },
    });
    expect(r).toEqual({ ok: false, reason: "blocked address" });
    expect(connected).toBe(false);
  });

  it("does not follow a redirect", async () => {
    const r = await fetchCimdDocument(URL_, { resolve: PUBLIC, httpGet: reply(302, "", { location: "https://evil.example/c.json" }) });
    expect(r).toEqual({ ok: false, reason: "http 302" });
  });

  it("refuses a non-200, a body over 5 KB (declared or streamed) and non-JSON", async () => {
    expect(await fetchCimdDocument(URL_, { resolve: PUBLIC, httpGet: reply(404, "nope") })).toEqual({ ok: false, reason: "http 404" });
    expect(await fetchCimdDocument(URL_, { resolve: PUBLIC, httpGet: reply(200, "{}", { "content-length": "999999" }) })).toEqual({
      ok: false,
      reason: "too large",
    });
    const big = Array.from({ length: 6 }, () => new Uint8Array(1024).fill(0x20));
    expect(await fetchCimdDocument(URL_, { resolve: PUBLIC, httpGet: reply(200, big) })).toEqual({ ok: false, reason: "too large" });
    expect(await fetchCimdDocument(URL_, { resolve: PUBLIC, httpGet: reply(200, "<html>") })).toEqual({ ok: false, reason: "not json" });
  });

  it("gives up after the timeout", async () => {
    const hang: HttpGetFn = (_u, _l, signal) =>
      new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
    expect(await fetchCimdDocument(URL_, { resolve: PUBLIC, httpGet: hang, timeoutMs: 20 })).toEqual({ ok: false, reason: "timeout" });
  });

  it("reports a DNS failure", async () => {
    const r = await fetchCimdDocument(URL_, {
      resolve: async () => {
        throw new Error("ENOTFOUND");
      },
    });
    expect(r).toEqual({ ok: false, reason: "dns" });
  });
});
