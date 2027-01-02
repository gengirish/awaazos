/**
 * Renders the "your payout details changed" email (lib/partner-payout-details.ts
 * rule 4) to HTML and text files with sample masked values, without sending
 * anything: fetch is replaced and the AgentMail key is a dummy.
 *
 *   AUTH_SECRET=x DATABASE_URL=postgresql://x@localhost/x \
 *     npx tsx scripts/partner/render-partner-payout-details-email.ts <out-dir>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "partner-payout-details-email");
mkdirSync(out, { recursive: true });
process.env.AGENTMAIL_API_KEY = "render-only";
process.env.AGENTMAIL_INBOX_ID = "render@example.test";
let captured: { subject: string; text: string; html: string } | null = null;
globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
  captured = JSON.parse(init?.body ?? "{}");
  return new Response(JSON.stringify({ message_id: "render" }), { status: 200 });
}) as typeof fetch;

async function main() {
  const { sendPartnerPayoutDetailsEmail } = await import("@/lib/email");
  const { payoutDetailsChangedLines } = await import("@/lib/partner-payout-details");
  const { SUPPORT_EMAIL } = await import("@/lib/business-contact");
  const lines = payoutDetailsChangedLines({
    payTo: { method: "upi", masked: "a•••@okhdfc" },
    tax: { panMasked: "••••••234K", panName: "Asha Rao", gstin: null },
    supportEmail: SUPPORT_EMAIL,
  });
  await sendPartnerPayoutDetailsEmail({ to: "asha@example.test", name: "Asha Rao", lines });
  if (!captured) throw new Error("nothing rendered");
  const c = captured as { subject: string; text: string; html: string };
  writeFileSync(path.join(out, "partner-payout-details.html"), c.html);
  writeFileSync(path.join(out, "partner-payout-details.txt"), `Subject: ${c.subject}\n\n${c.text}`);
  console.log(`wrote ${out}/partner-payout-details.html and .txt`);
}
void main();
