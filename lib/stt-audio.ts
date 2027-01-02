/**
 * The recording with a bare container type: "audio/webm;codecs=opus" → "audio/webm".
 *
 * MediaRecorder reports its codec as a MIME parameter. Sarvam matches the
 * multipart Content-Type against an exact list and answers 400 "Invalid file
 * type" to anything with a parameter, although it decodes the same bytes fine.
 */
export function withPlainAudioType(audio: Blob): Blob {
  const plain = audio.type.split(";")[0]!.trim().toLowerCase() || "audio/webm";
  return plain === audio.type ? audio : audio.slice(0, audio.size, plain);
}

/**
 * Short, log-safe reason for a failed provider call. Adapter errors read
 * "<Provider> STT HTTP <status>: <response body>"; only the status is kept,
 * because the body is the provider's text and could echo the request.
 */
export function sttErrorCode(err: unknown): string {
  if (!(err instanceof Error)) return "unknown";
  if (err.name === "AbortError") return "timeout";
  const status = /STT HTTP (\d{3})/.exec(err.message)?.[1];
  return status ? `http_${status}` : "unknown";
}
