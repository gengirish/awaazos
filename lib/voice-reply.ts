/**
 * Says a voice command's answer aloud (lib/voice-command.ts). Client-only.
 *
 * Same privacy rule as the order alert (lib/order-voice.ts): the text only goes
 * to a voice that runs on the device. A browser whose voices for this language
 * all send the text away stays silent; the answer is on screen either way.
 */

import { canSpeak } from "@/lib/order-voice";

/** Per-device "Read answers aloud" ("on" | "off"; unset = on). Off matters at a counter: answers include sales. */
export const VOICE_REPLY_PREF_KEY = "awz_voice_reply_v1";

export function readVoiceReplyPref(): boolean {
  try {
    return window.localStorage.getItem(VOICE_REPLY_PREF_KEY) !== "off";
  } catch {
    return true;
  }
}

export function writeVoiceReplyPref(on: boolean): void {
  try {
    window.localStorage.setItem(VOICE_REPLY_PREF_KEY, on ? "on" : "off");
  } catch {
    // Blocked storage: the choice just isn't remembered.
  }
}

type VoiceInfo = Pick<SpeechSynthesisVoice, "lang" | "localService">;

/**
 * The on-device voice for `lang`: exact tag, then the same language. "unlisted" =
 * the browser named no voices (phones often don't): let the system engine choose.
 * null = nothing on this device speaks it.
 */
export function pickReplyVoice<V extends VoiceInfo>(voices: readonly V[], lang: string): V | "unlisted" | null {
  if (voices.length === 0) return "unlisted";
  const tag = (v: V) => v.lang.replace("_", "-").toLowerCase();
  const want = lang.toLowerCase();
  const base = want.split("-")[0]!;
  const local = voices.filter((v) => v.localService);
  return local.find((v) => tag(v) === want) ?? local.find((v) => tag(v).split("-")[0] === base) ?? null;
}

/** `onDone` always comes, once: when it was said, couldn't be, or was cut off. */
export function speakReply(speech: string, lang: string, onDone?: () => void): void {
  let fallback: number | undefined;
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    window.clearTimeout(fallback);
    onDone?.();
  };
  if (!canSpeak()) return done();
  try {
    const synth = window.speechSynthesis;
    const voice = pickReplyVoice(synth.getVoices(), lang);
    if (!voice) return done();
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(speech);
    utterance.lang = lang;
    if (voice !== "unlisted") utterance.voice = voice;
    if (onDone) {
      utterance.onend = done;
      utterance.onerror = done;
      // Some phones never report the end of an utterance.
      fallback = window.setTimeout(done, 4_000 + speech.length * 120);
    }
    synth.speak(utterance);
  } catch {
    // Speech is a nicety; the answer is on screen.
    done();
  }
}

export function stopSpeaking(): void {
  if (!canSpeak()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    /* ignore */
  }
}
