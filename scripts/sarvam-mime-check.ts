/**
 * Live check that Sarvam accepts the recordings browsers really make.
 *
 * Speaks a Kannada order with Sarvam TTS, encodes it as Chrome (WebM/Opus) and
 * Safari (MP4/AAC) would, and sends each through the app's own adapter with the
 * MIME type MediaRecorder reports, codecs parameter included.
 * Needs ffmpeg and SARVAM_API_KEY (environment or .env). Costs a few paise.
 *
 *   npx tsx scripts/sarvam-mime-check.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

if (!process.env.SARVAM_API_KEY && fs.existsSync(".env")) process.loadEnvFile(".env");
// lib/env.ts needs these at import; nothing here uses them.
process.env.AUTH_SECRET ||= "unused-by-this-script-unused-by-this";
process.env.DATABASE_URL ||= "postgresql://unused:unused@localhost:5432/unused";

const PHRASE = "ಎರಡು ಮಸಾಲೆ ದೋಸೆ ಮತ್ತು ಒಂದು ಕಾಫಿ";
const CASES = [
  { type: "audio/webm;codecs=opus", ext: "webm", codec: "libopus" },
  { type: "audio/mp4;codecs=mp4a.40.2", ext: "mp4", codec: "aac" },
];

async function main() {
  const { transcribeAudio } = await import("@/lib/sarvam");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sarvam-mime-"));
  try {
    const tts = await fetch("https://api.sarvam.ai/text-to-speech", {
      method: "POST",
      headers: { "api-subscription-key": process.env.SARVAM_API_KEY ?? "", "content-type": "application/json" },
      body: JSON.stringify({ text: PHRASE, target_language_code: "kn-IN", model: "bulbul:v3" }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!tts.ok) throw new Error(`Sarvam TTS HTTP ${tts.status}`);
    const { audios } = (await tts.json()) as { audios: string[] };
    const wav = path.join(dir, "clip.wav");
    fs.writeFileSync(wav, Buffer.from(audios[0]!, "base64"));

    for (const { type, ext, codec } of CASES) {
      const file = path.join(dir, `clip.${ext}`);
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", wav, "-c:a", codec, file]);
      try {
        const { transcript } = await transcribeAudio(new Blob([fs.readFileSync(file)], { type }), "kn-IN");
        const ok = /dose|dosa/i.test(transcript);
        console.log(`${ok ? "PASS" : "FAIL"} ${type} -> ${transcript}`);
        if (!ok) process.exitCode = 1;
      } catch (err) {
        console.log(`FAIL ${type} -> ${err instanceof Error ? err.message : "unknown"}`);
        process.exitCode = 1;
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

void main();
