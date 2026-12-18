/**
 * Cloudflare Turnstile, server side: checks the token a /try visitor's browser got
 * from the widget. Server only. Unset `TURNSTILE_SECRET_KEY` → `not_configured`, and
 * the caller refuses: a public AI route never runs without it.
 *
 * A pass needs all three: `success`, the action the widget was rendered with, and a
 * hostname we serve (`PRODUCTION_HOSTS`). Cloudflare's answer to a secret it rejects
 * (`invalid-input-secret` / `missing-input-secret`) is `misconfigured`, never `failed`:
 * otherwise a wrong key would quietly turn every real visitor away as a bot.
 *
 * Cloudflare's test secrets (1x0000000000000000000000000000000AA always passes,
 * 2x…AA always fails) work for local runs and CI; their answers carry no real action
 * or hostname, so those two checks are skipped for them only.
 */
import { PRODUCTION_HOSTS } from "@/lib/canonical-host";

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TIMEOUT_MS = 5_000;
const TEST_SECRET = /^[123]x0+A[AB]$/;
const SECRET_ERRORS = new Set(["invalid-input-secret", "missing-input-secret"]);

export type TurnstileResult = "ok" | "failed" | "not_configured" | "misconfigured" | "unavailable";

export async function verifyTurnstile(
  token: string,
  ip: string | null,
  opts: {
    action: string;
    fetchImpl?: typeof fetch;
    secret?: string;
    hostnames?: readonly string[];
  },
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
    const data = (await res.json()) as {
      success?: unknown;
      "error-codes"?: unknown;
      action?: unknown;
      hostname?: unknown;
    };
    const codes = Array.isArray(data["error-codes"]) ? data["error-codes"] : [];
    if (codes.some((c) => typeof c === "string" && SECRET_ERRORS.has(c))) return "misconfigured";
    if (data.success !== true) return "failed";
    if (TEST_SECRET.test(secret)) return "ok";
    if (data.action !== opts.action) return "failed";
    const hosts = opts.hostnames ?? PRODUCTION_HOSTS;
    return typeof data.hostname === "string" && hosts.includes(data.hostname.toLowerCase()) ? "ok" : "failed";
  } catch {
    return "unavailable";
  }
}
