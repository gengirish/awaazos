/**
 * Renders the partner welcome email (lib/partner-welcome.ts) to HTML and text files
 * with sample values, without sending anything: fetch is replaced and the AgentMail
 * key is a dummy.
 *
 *   AUTH_SECRET=x DATABASE_URL=postgresql://x@localhost/x \
 *     npx tsx scripts/partner/render-partner-welcome-email.ts <out-dir> [replacement]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "partner-welcome-email");
const replacement = process.argv[3] === "replacement";
mkdirSync(out, { recursive: true });
process.env.AGENTMAIL_API_KEY = "render-only";
process.env.AGENTMAIL_INBOX_ID = "render@example.test";
let captured: { subject: string; text: string; html: string } | null = null;
globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
  captured = JSON.parse(init?.body ?? "{}");
  return new Response(JSON.stringify({ message_id: "render" }), { status: 200 });
}) as typeof fetch;

async function main() {
  const { sendPartnerWelcomeEmail } = await import("@/lib/email");
  const { partnerWelcomeLines } = await import("@/lib/partner-welcome");
  const signInUrl = "https://awaazdo.store/partner-invite/sample-token-not-real";
  const lines = partnerWelcomeLines({
    partnerName: "Asha Rao",
    terms: { shareBps: 1000, shareMonths: null },
    partnerLinkUrl: "https://awaazdo.store/go/asha-rao",
    signInUrl,
    expiresOn: "06/01/2027",
    linkDays: 7,
    hadLogin: replacement,
    termsUrl: "https://awaazdo.store/partner-terms",
    termsAccepting: true,
  });
  await sendPartnerWelcomeEmail({ to: "asha@example.test", name: "Asha Rao", lines, signInUrl });
  if (!captured) throw new Error("nothing rendered");
  const c = captured as { subject: string; text: string; html: string };
  writeFileSync(path.join(out, "partner-welcome.html"), c.html);
  writeFileSync(path.join(out, "partner-welcome.txt"), `Subject: ${c.subject}\n\n${c.text}`);
  console.log(`wrote ${out}/partner-welcome.html and .txt`);
}
void main();
