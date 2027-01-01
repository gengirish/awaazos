import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WebSpeechRecognition } from "@/hooks/useVoiceOrder";
import { createHandsFreeListener, IDLE_MS, MAX_QUICK_ENDS, RESTART_MS } from "@/lib/hands-free-listener";

class FakeRecognition {
  static made: FakeRecognition[] = [];
  lang = "";
  onresult: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onend: ((ev: unknown) => void) | null = null;
  started = false;
  aborted = false;
  constructor() {
    FakeRecognition.made.push(this);
  }
  start() {
    this.started = true;
  }
  stop() {}
  abort() {
    this.aborted = true;
    // Browsers report the abort after the fact.
    this.onerror?.({ error: "aborted" });
    this.onend?.({});
  }
  /** Finals so far, as one growing list. */
  hear(...texts: string[]) {
    this.onresult?.({ results: texts.map((t) => Object.assign([{ transcript: t }], { isFinal: true })) });
  }
  fail(error: string) {
    this.onerror?.({ error });
    this.onend?.({});
  }
}

const KNOWN = new Set(["next", "ready"]);

function setup() {
  const onPhrase = vi.fn((t: string) => KNOWN.has(t));
  const onEnd = vi.fn();
  const listener = createHandsFreeListener({
    create: () => new FakeRecognition() as unknown as WebSpeechRecognition,
    lang: "hi-IN",
    onPhrase,
    onEnd,
  });
  const current = () => FakeRecognition.made.at(-1)!;
  return { listener, onPhrase, onEnd, current, made: () => FakeRecognition.made.length };
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeRecognition.made = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe("createHandsFreeListener", () => {
  it("hands over each new phrase once, and drops a phone's repeat", () => {
    const t = setup();
    t.listener.start();
    expect(t.current()).toMatchObject({ lang: "hi-IN", started: true });
    t.current().hear("next");
    t.current().hear("next", "next");
    vi.advanceTimersByTime(2_000);
    t.current().hear("next", "next", "ready");
    expect(t.onPhrase.mock.calls.flat()).toEqual(["next", "ready"]);
  });

  it("starts again when the browser ends a take", () => {
    const t = setup();
    t.listener.start();
    vi.advanceTimersByTime(8_000);
    t.current().fail("no-speech");
    vi.advanceTimersByTime(RESTART_MS);
    expect(t.made()).toBe(2);
    expect(t.onEnd).not.toHaveBeenCalled();
  });

  it("hears nothing while paused, and is back after", () => {
    const t = setup();
    t.listener.start();
    const first = t.current();
    t.listener.pause();
    expect(first.aborted).toBe(true);
    first.hear("ready");
    vi.advanceTimersByTime(60_000);
    expect(t.onPhrase).not.toHaveBeenCalled();
    expect(t.made()).toBe(1);
    t.listener.resume();
    vi.advanceTimersByTime(RESTART_MS);
    expect(t.made()).toBe(2);
  });

  it("does not come back from a pause once stopped, nor open the mic while an answer is read", () => {
    const t = setup();
    t.listener.pause();
    t.listener.start();
    vi.advanceTimersByTime(5_000);
    expect(t.made()).toBe(0);
    t.listener.stop();
    t.listener.resume();
    vi.advanceTimersByTime(5_000);
    expect(t.made()).toBe(0);
  });

  it("ignores the rest of a take once a word paused it", () => {
    const t = setup();
    t.onPhrase.mockImplementation(() => {
      t.listener.pause();
      return true;
    });
    t.listener.start();
    t.current().hear("ready", "yes");
    expect(t.onPhrase.mock.calls.flat()).toEqual(["ready"]);
  });

  it.each([
    ["not-allowed", "blocked"],
    ["language-not-supported", "unsupported"],
  ])("%s ends it at once as %s", (code, why) => {
    const t = setup();
    t.listener.start();
    t.current().fail(code);
    vi.advanceTimersByTime(60_000);
    expect(t.onEnd.mock.calls).toEqual([[why]]);
    expect(t.made()).toBe(1);
  });

  it("gives up after several failures in a row, not one", () => {
    const t = setup();
    t.listener.start();
    for (let i = 0; i < MAX_QUICK_ENDS; i++) {
      expect(t.onEnd).not.toHaveBeenCalled();
      t.current().fail("network");
      vi.advanceTimersByTime(RESTART_MS * 10);
    }
    expect(t.onEnd.mock.calls).toEqual([["offline"]]);
    expect(t.made()).toBe(MAX_QUICK_ENDS);
  });

  it("stops after a long time without a word it knows; a known word starts the wait again", () => {
    const t = setup();
    t.listener.start();
    vi.advanceTimersByTime(IDLE_MS - 1_000);
    t.current().hear("next");
    t.current().hear("next", "someone talking");
    vi.advanceTimersByTime(IDLE_MS - 1_000);
    expect(t.onEnd).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(t.onEnd.mock.calls).toEqual([["idle"]]);
    expect(t.current().aborted).toBe(true);
  });

  it("says so when the browser has no recogniser", () => {
    const onEnd = vi.fn();
    createHandsFreeListener({ create: () => null, lang: "en-IN", onPhrase: () => false, onEnd }).start();
    expect(onEnd).toHaveBeenCalledWith("unsupported");
  });
});
