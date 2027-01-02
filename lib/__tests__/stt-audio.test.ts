import { describe, expect, it } from "vitest";

import { sttErrorCode, withPlainAudioType } from "@/lib/stt-audio";

const bytes = new Uint8Array([1, 2, 3, 4]);

describe("withPlainAudioType", () => {
  it.each([
    ["audio/webm;codecs=opus", "audio/webm"],
    ["audio/webm; codecs=opus", "audio/webm"],
    ["audio/mp4;codecs=mp4a.40.2", "audio/mp4"],
    ["audio/webm", "audio/webm"],
    ["", "audio/webm"],
  ])("%j becomes %j with the same bytes", async (type, expected) => {
    const out = withPlainAudioType(new Blob([bytes], { type }));
    expect(out.type).toBe(expected);
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(bytes);
  });
});

describe("sttErrorCode", () => {
  it("keeps the status and drops the provider's response body", () => {
    expect(sttErrorCode(new Error("Sarvam STT HTTP 400: Invalid file type"))).toBe("http_400");
  });

  it("names a timeout", () => {
    expect(sttErrorCode(new DOMException("aborted", "AbortError"))).toBe("timeout");
  });

  it("never passes an unrecognised message through", () => {
    expect(sttErrorCode(new Error("something with details"))).toBe("unknown");
    expect(sttErrorCode("text")).toBe("unknown");
  });
});
