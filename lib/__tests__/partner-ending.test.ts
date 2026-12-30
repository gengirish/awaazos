import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatIstDate } from "@/lib/datetime";
import { sendPartnerFinalStatementEmail } from "@/lib/email";
import { logger } from "@/lib/logger";
import {
  PARTNER_ENDED_BY,
  PARTNER_END_FIELD_TEXT,
  finalStatementLines,
  isPartnerEndedBy,
  partnerEndSchema,
  type FinalStatementInput,
} from "@/lib/partner-ending";
import { PARTNER_TERMS_SECTIONS } from "@/lib/partner-terms";

describe("partnerEndSchema", () => {
  it("takes each ending kind and lower-cases the typed code", () => {
    for (const endedBy of PARTNER_ENDED_BY) {
      const reason = endedBy === "conduct" ? "Posted the link in groups they are not a member of." : undefined;
      const out = partnerEndSchema.parse({ endedBy, reason, confirmCode: "  Asha-Rao " });
      expect(out.endedBy).toBe(endedBy);
      expect(out.confirmCode).toBe("asha-rao");
    }
  });

  it("a conduct ending needs a reason of at least 10 characters; the others don't", () => {
    const bad = partnerEndSchema.safeParse({ endedBy: "conduct", reason: "spam", confirmCode: "asha" });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]).toMatchObject({ path: ["reason"], message: PARTNER_END_FIELD_TEXT.reasonEmpty });
    expect(partnerEndSchema.parse({ endedBy: "partner_asked", confirmCode: "asha" }).reason).toBeNull();
  });

  it("refuses an unknown kind, a missing code and an over-long reason", () => {
    expect(partnerEndSchema.safeParse({ endedBy: "fired", confirmCode: "asha" }).success).toBe(false);
    expect(partnerEndSchema.safeParse({ endedBy: "our_decision", confirmCode: " " }).success).toBe(false);
    expect(partnerEndSchema.safeParse({ endedBy: "conduct", reason: "x".repeat(501), confirmCode: "a" }).success).toBe(false);
  });

  it("isPartnerEndedBy knows exactly the three kinds", () => {
    for (const v of PARTNER_ENDED_BY) expect(isPartnerEndedBy(v)).toBe(true);
    for (const v of ["", "conduct ", null, 3]) expect(isPartnerEndedBy(v)).toBe(false);
  });
});

const BASE: FinalStatementInput = {
  partnerName: "Asha Rao",
  code: "asha",
  endedAt: new Date("2026-12-30T06:30:00Z"),
  endedBy: "partner_asked",
  reason: null,
  snapshot: { earnedPaise: 123_456_78, heldPaise: 59_000, paidPaise: 50_000, payablePaise: 113_456_78 - 59_000, storeCount: 3, payingStores: 2 },
  stores: [
    { name: "Meera's Kitchen", signedUpAt: new Date("2026-10-01T06:30:00Z"), firstPaidAt: new Date("2026-10-20T06:30:00Z"), terms: { shareBps: 1000, shareMonths: null } },
    { name: "Ravi Bakes", signedUpAt: new Date("2026-12-01T06:30:00Z"), firstPaidAt: null, terms: { shareBps: 1500, shareMonths: 12 } },
  ],
  payouts: [{ paidAt: new Date("2026-12-09T06:30:00Z"), grossPaise: 50_000, tdsPaise: 0, netPaise: 50_000, reference: "UTR123" }],
};

describe("finalStatementLines", () => {
  it("states who ended it, the money in Indian grouping, the stores and the payouts", () => {
    const l = finalStatementLines(BASE, formatIstDate);
    expect(l.facts).toEqual(["Partner: Asha Rao", "Partner code: asha", "Ended on: 30/12/2026 (you asked to end it)"]);
    expect(l.money).toContain("Earned so far: ₹1,23,456.78");
    expect(l.money).toContain("Stores you brought: 3 (2 paying)");
    expect(l.afterwards[0]).toBe("From this date your link no longer counts new sign-ups.");
    expect(l.afterwards[1]).toBe("Stores you already brought keep earning for you on their own terms.");
    expect(l.stores[0]).toBe("Meera's Kitchen: signed up 01/10/2026, first paid 20/10/2026, 10% for as long as the store pays");
    expect(l.stores[1]).toContain("not paid yet");
    expect(l.payouts[0]).toBe("09/12/2026: settled ₹500.00, TDS ₹0.00, sent ₹500.00 (ref UTR123)");
  });

  it("a conduct ending carries the reason and keeps the terms' right to stop paying on stores brought in breach", () => {
    const l = finalStatementLines({ ...BASE, endedBy: "conduct", reason: "Messages sent to people who hadn't agreed." }, formatIstDate);
    expect(l.facts).toContain("Why: Messages sent to people who hadn't agreed.");
    expect(l.facts[2]).toContain("the partner conduct rules were broken");
    expect(l.afterwards[1]).toContain("unless we tell you separately");
  });

  it("never shows a reason on a non-conduct ending, and never a negative payable", () => {
    const l = finalStatementLines({ ...BASE, reason: "internal note", snapshot: { ...BASE.snapshot, payablePaise: -2000 } }, formatIstDate);
    expect(l.facts.join("\n")).not.toContain("internal note");
    expect(l.money).toContain("Payable now: ₹0.00");
  });

  it("matches what the terms promise when it ends", () => {
    const ending = PARTNER_TERMS_SECTIONS.find((s) => s.id === "ending")!;
    expect(ending.points.join(" ")).toContain("We email you a final statement.");
  });
});

describe("sendPartnerFinalStatementEmail", () => {
  const fetchMock = vi.fn();
  const lines = finalStatementLines({ ...BASE, partnerName: "Asha <b>Rao</b>" }, formatIstDate);
  const INPUT = {
    to: "partner@example.test",
    name: "Asha <b>Rao</b>",
    endedOn: "30/12/2026",
    lines,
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

  it("sends every line in both the text and the HTML body", async () => {
    await expect(sendPartnerFinalStatementEmail(INPUT)).resolves.toEqual({ delivered: true });
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string);
    expect(body.to).toEqual(["partner@example.test"]);
    expect(body.subject).toBe("Your AwaazDo partner arrangement has ended: final statement");
    expect(body.labels).toEqual(["partner-final-statement", "transactional"]);
    for (const line of [...lines.money, ...lines.afterwards, ...lines.stores, ...lines.payouts]) {
      expect(body.text).toContain(line);
    }
    expect(body.text).toContain("Stores you brought (2):");
    expect(body.text).toContain(INPUT.statementUrl);
    expect(body.html).toContain("Earned so far: ₹1,23,456.78");
    expect(body.html).toContain("Where things stood on 30/12/2026");
    expect(body.html).toContain('href="https://awaazdo.store/partner/statement"');
  });

  it("escapes names in the HTML", async () => {
    await sendPartnerFinalStatementEmail(INPUT);
    const { html } = JSON.parse(fetchMock.mock.calls[0]![1].body as string);
    expect(html).toContain("Asha &lt;b&gt;Rao&lt;/b&gt;");
    expect(html).toContain("Meera&#39;s Kitchen");
    expect(html).not.toContain("<b>Rao</b>");
  });

  it("reports no provider, or a rejection, without throwing or logging the address", async () => {
    const spies = [vi.spyOn(logger, "info"), vi.spyOn(logger, "warn"), vi.spyOn(logger, "error")];
    fetchMock.mockResolvedValue(new Response("nope", { status: 500 }));
    await expect(sendPartnerFinalStatementEmail(INPUT)).resolves.toEqual({ delivered: false });
    vi.stubEnv("AGENTMAIL_API_KEY", "");
    await expect(sendPartnerFinalStatementEmail(INPUT)).resolves.toEqual({ delivered: false });
    expect(JSON.stringify(spies.flatMap((s) => s.mock.calls))).not.toContain("partner@example.test");
  });
});
