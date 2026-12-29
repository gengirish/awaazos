/**
 * Renders the final statement email (lib/partner-ending.ts) to HTML and text files
 * with sample figures, without sending anything: fetch is replaced and the
 * AgentMail key is a dummy. For checking the email's layout before it reaches a
 * partner.
 *
 *   AUTH_SECRET=x DATABASE_URL=postgresql://x@localhost/x \
 *     npx tsx scripts/partner/render-final-statement-email.ts <out-dir> [conduct]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "final-statement-email");
const conduct = process.argv[3] === "conduct";
mkdirSync(out, { recursive: true });
process.env.AGENTMAIL_API_KEY = "render-only";
process.env.AGENTMAIL_INBOX_ID = "render@example.test";
let captured: { subject: string; text: string; html: string } | null = null;
globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
  captured = JSON.parse(init?.body ?? "{}");
  return new Response(JSON.stringify({ message_id: "render" }), { status: 200 });
}) as typeof fetch;

async function main() {
  const { formatIstDate } = await import("@/lib/datetime");
  const { sendPartnerFinalStatementEmail } = await import("@/lib/email");
  const { finalStatementLines } = await import("@/lib/partner-ending");
  const endedAt = new Date("2026-12-30T06:30:00Z");
  const lines = finalStatementLines(
    {
      partnerName: "Asha Rao",
      code: "asha-rao",
      endedAt,
      endedBy: conduct ? "conduct" : "partner_asked",
      reason: conduct ? "Posted the partner link in WhatsApp groups they are not a member of, after a warning on 10/12/2026." : null,
      snapshot: { earnedPaise: 200_000, heldPaise: 100_000, paidPaise: 50_000, payablePaise: 50_000, storeCount: 2, payingStores: 1 },
      stores: [
        { name: "Meera's Home Kitchen", signedUpAt: new Date("2026-10-01T06:30:00Z"), firstPaidAt: new Date("2026-10-20T06:30:00Z"), terms: { shareBps: 1000, shareMonths: null } },
        { name: "Ravi Bakes", signedUpAt: new Date("2026-12-01T06:30:00Z"), firstPaidAt: null, terms: { shareBps: 1000, shareMonths: null } },
      ],
      payouts: [{ paidAt: new Date("2026-12-09T06:30:00Z"), grossPaise: 50_000, tdsPaise: 0, netPaise: 50_000, reference: "UTR4417ABCD" }],
    },
    formatIstDate,
  );
  await sendPartnerFinalStatementEmail({
    to: "asha@example.test",
    name: "Asha Rao",
    endedOn: formatIstDate(endedAt),
    lines,
    statementUrl: "https://awaazdo.store/partner/statement",
    termsUrl: "https://awaazdo.store/partner-terms",
  });
  if (!captured) throw new Error("nothing rendered");
  const c = captured as { subject: string; text: string; html: string };
  writeFileSync(path.join(out, "final-statement.html"), c.html);
  writeFileSync(path.join(out, "final-statement.txt"), `Subject: ${c.subject}\n\n${c.text}`);
  console.log(`wrote ${out}/final-statement.html and .txt`);
}
void main();
