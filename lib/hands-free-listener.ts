/**
 * Keeps the browser's speech recogniser on for hands-free mode (lib/hands-free.ts).
 * Client-only; the recogniser is passed in, so the rules are testable.
 *
 * A recogniser ends by itself after a phrase or some silence, so it is started again each
 * time. It stops for good when the browser refuses, when it keeps failing, or after
 * `IDLE_MS` without a word it knows (a forgotten phone must not listen all night). It is
 * paused while an answer is read out, or it would hear itself.
 *
 * Its timers are on the device only: nothing here calls a server.
 */

import type { WebSpeechRecognition } from "@/hooks/useVoiceOrder";
import { mapWebSpeechErrorCode } from "@/lib/voice-error";

export const IDLE_MS = 20 * 60_000;
export const RESTART_MS = 300;
/** Ends this soon after starting, this many times running, mean it isn't working. */
const QUICK_END_MS = 1_000;
export const MAX_QUICK_ENDS = 5;
/** Some phones report one phrase as final twice. */
const ECHO_MS = 1_200;

export type ListenEnd = "blocked" | "unsupported" | "offline" | "failed" | "idle";

export type HandsFreeListener = {
  start: () => void;
  stop: () => void;
  /** Off while an answer is read out. */
  pause: () => void;
  /** On again, unless it was stopped meanwhile. */
  resume: () => void;
};

type Timer = ReturnType<typeof setTimeout> | null;

export function createHandsFreeListener(opts: {
  /** A new recogniser, or null when this browser has none. */
  create: () => WebSpeechRecognition | null;
  lang: string;
  /** Returns true when the phrase was one it knows. */
  onPhrase: (text: string) => boolean;
  /** It stopped by itself. Not called for `stop()`. */
  onEnd: (why: ListenEnd) => void;
}): HandsFreeListener {
  let wanted = false;
  let paused = false;
  let rec: WebSpeechRecognition | null = null;
  let restart: Timer = null;
  let idle: Timer = null;
  let quickEnds = 0;
  let last = { text: "", at: -Infinity };

  function cancel(t: Timer): null {
    if (t !== null) clearTimeout(t);
    return null;
  }

  function openIn(ms: number) {
    restart = cancel(restart);
    restart = setTimeout(() => {
      restart = null;
      open();
    }, ms);
  }

  function drop() {
    restart = cancel(restart);
    const old = rec;
    // First: every handler ignores a recogniser that is no longer the current one.
    rec = null;
    if (!old) return;
    try {
      old.abort();
    } catch {
      /* already over */
    }
  }

  function stop() {
    wanted = false;
    idle = cancel(idle);
    drop();
  }

  function end(why: ListenEnd) {
    stop();
    opts.onEnd(why);
  }

  function armIdle() {
    idle = cancel(idle);
    idle = setTimeout(() => end("idle"), IDLE_MS);
  }

  function open() {
    if (!wanted || paused || rec) return;
    const r = opts.create();
    if (!r) return end("unsupported");
    const startedAt = Date.now();
    let seen = 0;
    let heard = false;
    let failure: ListenEnd | null = null;
    r.lang = opts.lang;
    r.continuous = true;
    r.interimResults = false;
    r.maxAlternatives = 1;
    r.onresult = (ev) => {
      if (rec !== r) return;
      heard = true;
      for (; seen < ev.results.length; seen++) {
        const result = ev.results[seen]!;
        if (!result.isFinal) break;
        const text = result[0]?.transcript.trim() ?? "";
        const at = Date.now();
        if (!text || (text === last.text && at - last.at < ECHO_MS)) continue;
        last = { text, at };
        if (opts.onPhrase(text) && wanted) armIdle();
        // The word may have paused or stopped us: what came after it is stale.
        if (rec !== r) return;
      }
    };
    r.onerror = (ev) => {
      if (rec !== r) return;
      const reason = mapWebSpeechErrorCode(ev.error);
      if (reason === "mic_denied") failure = "blocked";
      else if (reason === "lang_not_supported_stt") failure = "unsupported";
      else if (reason === "network_error") failure = "offline";
      // Silence is normal here; anything else counts through the quick ends below.
    };
    r.onend = () => {
      if (rec !== r) return;
      rec = null;
      if (failure === "blocked" || failure === "unsupported") return end(failure);
      quickEnds = !heard && (failure !== null || Date.now() - startedAt < QUICK_END_MS) ? quickEnds + 1 : 0;
      if (quickEnds >= MAX_QUICK_ENDS) return end(failure ?? "failed");
      openIn(RESTART_MS * (quickEnds + 1));
    };
    rec = r;
    try {
      r.start();
    } catch {
      rec = null;
      end("failed");
    }
  }

  return {
    start() {
      if (wanted) return;
      wanted = true;
      quickEnds = 0;
      armIdle();
      open();
    },
    stop,
    pause() {
      paused = true;
      drop();
    },
    resume() {
      if (!paused) return;
      paused = false;
      // The recogniser just aborted needs a moment before another may start.
      if (wanted) openIn(RESTART_MS);
    },
  };
}
