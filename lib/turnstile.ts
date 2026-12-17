/**
 * Cloudflare Turnstile, server side: checks the token a /try visitor's browser got
 * from the widget. Server only. Unset `TURNSTILE_SECRET_KEY` → `not_configured`, and
 * the caller refuses: a public AI route never runs without it.
 *
 * Cloudflare's test secrets work here too (e.g. 1x0000000000000000000000000000000AA
 * always passes), for local runs and CI.
 */
const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TIMEOUT_MS = 5_000;

export type TurnstileResult = "ok" | "failed" | "not_configured" | "unavailable";

export async function verifyTurnstile(
  token: string,
  ip: string | null,
  opts: { fetchImpl?: typeof fetch; secret?: string } = {},
): Promise<TurnstileResult> {
  const secret = opts.secret ?? process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) return "not_configured";
  const body = new URLSearchParams({ secret, response: token });
  if (ip && ip !== "unknown") body.set("remoteip", ip);
  try {
    const res = await (opts.fetchImpl ?? fetch)(SITEVERIFY_URL, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return "unavailable";
    const data = (await res.json()) as { success?: unknown };
    return data.success === true ? "ok" : "failed";
  } catch {
    return "unavailable";
  }
}
