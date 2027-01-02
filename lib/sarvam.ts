import { requireEnv } from "@/lib/env";
import { withPlainAudioType } from "@/lib/stt-audio";

const SARVAM_STT_URL = "https://api.sarvam.ai/speech-to-text";
const STT_TIMEOUT_MS = 5_000;

// Sarvam deprecated `saaras:v2` in early 2026. Default to the newest Saaras
// production model; allow override via env so we don't need a deploy to swap
// model families if Sarvam ships another revision.
const DEFAULT_STT_MODEL = "saaras:v3";

export type SarvamLang = "te-IN" | "kn-IN" | "ta-IN";

type SarvamSpeechToTextResponse = {
  request_id?: string | null;
  transcript: string;
  language_code?: string | null;
  language_probability?: number | null;
};

/**
 * Sarvam Saaras STT (REST). API key + model are read only when this runs
 * (not at module load) so a missing env var never breaks `next build`.
 */
export async function transcribeAudio(
  audio: Blob,
  lang: SarvamLang,
): Promise<{ transcript: string; confidence: number }> {
  const apiKey = requireEnv("SARVAM_API_KEY");
  const model = (process.env.SARVAM_STT_MODEL || DEFAULT_STT_MODEL).trim();

  const body = new FormData();
  body.append("file", withPlainAudioType(audio), "recording.webm");
  body.append("model", model);
  body.append("language_code", lang);
  // Latin-script output ("eradu masala dosa"), which is what the menu, the
  // parse prompts and the server-side name match are written in. The default
  // mode returns native script. `mode` exists on saaras:v3 only.
  if (model.startsWith("saaras:v3")) body.append("mode", "translit");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), STT_TIMEOUT_MS);

  try {
    const res = await fetch(SARVAM_STT_URL, {
      method: "POST",
      headers: {
        "api-subscription-key": apiKey,
      },
      body,
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Sarvam STT HTTP ${res.status}${errText ? `: ${errText.slice(0, 200)}` : ""}`);
    }

    const data = (await res.json()) as SarvamSpeechToTextResponse;
    const transcript = typeof data.transcript === "string" ? data.transcript : "";
    const confidence =
      typeof data.language_probability === "number" ? data.language_probability : 0.85;

    return { transcript, confidence };
  } finally {
    clearTimeout(timeout);
  }
}
