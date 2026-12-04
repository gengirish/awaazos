import { lastFourDigits } from "@/lib/phone";

/**
 * Sends a store-builder demo claim's WhatsApp code (lib/demo-claim-verify-server.ts).
 *
 * A code to a number that never wrote to us is a business-initiated message, so
 * WhatsApp needs an approved template. The real sender is Gupshup's template API,
 * used only when GUPSHUP_API_KEY, GUPSHUP_APP_NAME, GUPSHUP_SOURCE_NUMBER and
 * DEMO_CLAIM_OTP_TEMPLATE (the approved template's id, one `{{1}}` = the code) are
 * all set; otherwise the method shows as unavailable and nothing is sent.
 *
 * Logs carry the phone's last 4 digits at most, never the code.
 */
export interface ClaimOtpSender {
  readonly available: boolean;
  send(to: string, code: string): Promise<{ ok: boolean }>;
}

export const unavailableSender: ClaimOtpSender = {
  available: false,
  async send() {
    return { ok: false };
  },
};

function env(key: string): string {
  return (process.env[key] ?? "").trim();
}

export function gupshupSenderConfigured(): boolean {
  return Boolean(
    env("GUPSHUP_API_KEY") && env("GUPSHUP_APP_NAME") && env("GUPSHUP_SOURCE_NUMBER") && env("DEMO_CLAIM_OTP_TEMPLATE"),
  );
}

export const gupshupTemplateSender: ClaimOtpSender = {
  available: true,
  async send(to: string, code: string) {
    const started = Date.now();
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 8000);
    const body = new URLSearchParams({
      channel: "whatsapp",
      source: env("GUPSHUP_SOURCE_NUMBER"),
      // Gupshup wants the number without "+".
      destination: to.replace(/^\+/, ""),
      "src.name": env("GUPSHUP_APP_NAME"),
      template: JSON.stringify({ id: env("DEMO_CLAIM_OTP_TEMPLATE"), params: [code] }),
    });
    try {
      const res = await fetch("https://api.gupshup.io/wa/api/v1/template/msg", {
        method: "POST",
        headers: { apikey: env("GUPSHUP_API_KEY"), "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        signal: controller.signal,
      });
      console.log(
        JSON.stringify({
          integration: "gupshup",
          purpose: "demo_claim_otp",
          ok: res.ok,
          status: res.status,
          latencyMs: Date.now() - started,
          phoneLast4: lastFourDigits(to),
        }),
      );
      return { ok: res.ok };
    } catch (err) {
      console.error(
        JSON.stringify({
          integration: "gupshup",
          purpose: "demo_claim_otp",
          ok: false,
          error: err instanceof Error ? err.name : "unknown",
          phoneLast4: lastFourDigits(to),
        }),
      );
      return { ok: false };
    } finally {
      clearTimeout(t);
    }
  },
};

/** The sender for this deployment: Gupshup when fully configured, else unavailable. */
export function claimOtpSender(): ClaimOtpSender {
  return gupshupSenderConfigured() ? gupshupTemplateSender : unavailableSender;
}

/** AwaazDo's Instagram account that claim codes are DMed to (DEMO_CLAIM_INSTAGRAM_HANDLE), bare; null = off. */
export function ourInstagramHandle(): string | null {
  const h = env("DEMO_CLAIM_INSTAGRAM_HANDLE").replace(/^@+/, "").toLowerCase();
  return h || null;
}
