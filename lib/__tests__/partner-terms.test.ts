import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AFFILIATE_COOKIE_DAYS, AFFILIATE_HOLD_DAYS } from "@/lib/affiliate";
import { formatIstDate } from "@/lib/datetime";
import { sendPartnerTermsEmail } from "@/lib/email";
import { logger } from "@/lib/logger";
import {
  PARTNER_TERMS_SECTIONS,
  PARTNER_TERMS_VERSION,
  hasAcceptedCurrentTerms,
  isPartnerTermsVersion,
  partnerConfirmationFacts,
  partnerTermsAccepting,
  partnerTermsPlainText,
} from "@/lib/partner-terms";

describe("partner terms text", () => {
  it("has a dated version and unique section ids", () => {
    expect(isPartnerTermsVersion(PARTNER_TERMS_VERSION)).toBe(true);
    const ids = PARTNER_TERMS_SECTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of PARTNER_TERMS_SECTIONS) expect(s.points.length).toBeGreaterThan(0);
  });

  it("states the rules the code enforces, from the same constants", () => {
    const text = partnerTermsPlainText().join("\n");
    expect(text).toContain(`within ${AFFILIATE_COOKIE_DAYS} days`);
    expect(text).toContain(`${AFFILIATE_HOLD_DAYS} days after each payment`);
    expect(text).toContain("₹500.00 or more");
    expect(text).toContain("never to stores you have already brought");
    expect(text).toContain("not employment, agency, franchise, joint venture or a partnership in the legal sense");
    expect(text).toContain("We never delete these records");
  });

  it("prints every section, numbered, in the plain text", () => {
    const lines = partnerTermsPlainText();
    PARTNER_TERMS_SECTIONS.forEach((s, i) => expect(lines).toContain(`${i + 1}. ${s.title}`));
  });

  it("accepting is on only for exactly '1'", () => {
    expect(partnerTermsAccepting("1")).toBe(true);
    for (const v of [undefined, "", "0", "true", "yes", " 1"]) expect(partnerTermsAccepting(v)).toBe(false);
  });

  it("only the current version counts as accepted", () => {
    expect(hasAcceptedCurrentTerms(PARTNER_TERMS_VERSION)).toBe(true);
    expect(hasAcceptedCurrentTerms("2020-01-01")).toBe(false);
    expect(hasAcceptedCurrentTerms(null)).toBe(false);
    expect(isPartnerTermsVersion("2026-1-1")).toBe(false);
    expect(isPartnerTermsVersion(20261229)).toBe(false);
  });

  it("restates the partner, code, version, date and share", () => {
    const facts = partnerConfirmationFacts(
      {
        partnerName: "Asha Rao",
        code: "asha",
        version: PARTNER_TERMS_VERSION,
        acceptedAt: new Date("2026-12-29T06:00:00Z"),
        terms: { shareBps: 1000, shareMonths: null },
      },
      formatIstDate,
    );
    expect(facts).toEqual([
      "Partner: Asha Rao",
      "Partner code: asha",
      `Terms version: ${PARTNER_TERMS_VERSION}, accepted on 29/12/2026`,
      "Your share for new stores: 10% for as long as the store pays (of what each store pays us, excluding GST, from its first payment)",
    ]);
  });
});

describe("sendPartnerTermsEmail", () => {
  const fetchMock = vi.fn();
  const INPUT = {
    to: "partner@example.test",
    name: "Asha <b>Rao</b>",
    facts: ["Partner: Asha <b>Rao</b>", "Partner code: asha"],
    sections: PARTNER_TERMS_SECTIONS,
    version: PARTNER_TERMS_VERSION,
    statementUrl: "https://awaazdo.store/partner/statement",
    termsUrl: "https://awaazdo.store/partner-terms",
  };

  beforeEach(() => {
    vi.stubEnv("AGENTMAIL_API_KEY", "test-key");
    vi.stubEnv("AGENTMAIL_INBOX_ID", "inbox@example.test");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ message_id: "m1" }), { status: 200 }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("sends the record and the full text, in both text and HTML", async () => {
    await expect(sendPartnerTermsEmail(INPUT)).resolves.toEqual({ delivered: true });
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string);
    expect(body.to).toEqual(["partner@example.test"]);
    expect(body.subject).toBe(`Your AwaazDo partner terms (version ${PARTNER_TERMS_VERSION})`);
    expect(body.labels).toEqual(["partner-terms", "transactional"]);
    expect(body.reply_to).toEqual(["hello@awaazdo.store"]);
    for (const s of PARTNER_TERMS_SECTIONS) {
      expect(body.text).toContain(s.title);
      for (const p of s.points) expect(body.text).toContain(p);
    }
    expect(body.text).toContain("Partner code: asha");
    expect(body.text).toContain(INPUT.statementUrl);
    expect(body.html).toContain('href="https://awaazdo.store/partner/statement"');
    expect(body.html).toContain(escapeOnce(PARTNER_TERMS_SECTIONS[0]!.title));
  });

  it("escapes partner-entered text in the HTML", async () => {
    await sendPartnerTermsEmail(INPUT);
    const { html } = JSON.parse(fetchMock.mock.calls[0]![1].body as string);
    expect(html).toContain("Asha &lt;b&gt;Rao&lt;/b&gt;");
    expect(html).not.toContain("<b>Rao</b>");
  });

  it("reports no provider, or a rejection, without throwing or logging the address", async () => {
    const spies = [vi.spyOn(logger, "info"), vi.spyOn(logger, "warn"), vi.spyOn(logger, "error")];
    fetchMock.mockResolvedValue(new Response("nope", { status: 500 }));
    await expect(sendPartnerTermsEmail(INPUT)).resolves.toEqual({ delivered: false });
    vi.stubEnv("AGENTMAIL_API_KEY", "");
    await expect(sendPartnerTermsEmail(INPUT)).resolves.toEqual({ delivered: false });
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    expect(logged).not.toContain("partner@example.test");
  });
});

function escapeOnce(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
