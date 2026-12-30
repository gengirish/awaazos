import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sendPartnerWelcomeEmail } from "@/lib/email";
import { logger } from "@/lib/logger";
import {
  PARTNER_WELCOME_ERROR_TEXT,
  partnerLoginLinkSchema,
  partnerWelcomeLines,
  sameEmail,
  type PartnerWelcomeInput,
} from "@/lib/partner-welcome";

const BASE: PartnerWelcomeInput = {
  partnerName: "Asha Rao",
  terms: { shareBps: 1000, shareMonths: null },
  partnerLinkUrl: "https://awaazdo.store/go/asha-rao",
  signInUrl: "https://awaazdo.store/partner-invite/tok_secret_123",
  expiresOn: "06/01/2027",
  linkDays: 7,
  hadLogin: false,
  termsUrl: "https://awaazdo.store/partner-terms",
  termsAccepting: true,
};

describe("sameEmail", () => {
  it("ignores case and surrounding spaces, never matches a missing address", () => {
    expect(sameEmail(" Asha@Example.test ", "asha@example.test")).toBe(true);
    expect(sameEmail("asha@example.test", "asha@example.tes")).toBe(false);
    expect(sameEmail(null, "asha@example.test")).toBe(false);
    expect(sameEmail("", "")).toBe(false);
  });
});

describe("partnerLoginLinkSchema", () => {
  it("an empty body just makes the link; confirmEmail is trimmed; unknown keys are refused", () => {
    expect(partnerLoginLinkSchema.parse({})).toEqual({});
    expect(partnerLoginLinkSchema.parse({ confirmEmail: " a@b.test " })).toEqual({ confirmEmail: "a@b.test" });
    expect(partnerLoginLinkSchema.safeParse({ to: "x@y.test" }).success).toBe(false);
  });

  it("has words for every refusal the route can give", () => {
    for (const code of ["partner_email_changed", "no_partner_email", "affiliate_ended"]) {
      expect(PARTNER_WELCOME_ERROR_TEXT[code]).toBeTruthy();
    }
  });
});

describe("partnerWelcomeLines", () => {
  it("welcomes a new partner with their link, share, the link's expiry and the terms to accept", () => {
    const l = partnerWelcomeLines(BASE);
    expect(l.subject).toBe("Welcome to the AwaazDo partner programme");
    expect(l.facts).toEqual([
      "Your link: https://awaazdo.store/go/asha-rao",
      "Your share: 10% for as long as the store pays",
    ]);
    expect(l.signIn).toContain("works once, until 06/01/2027 (7 days)");
    expect(l.terms).toBe("Please read the partner terms (https://awaazdo.store/partner-terms) and accept them on your partner page.");
    expect(l.notYou).toContain("don't forward it");
  });

  it("a partner who already has a login gets a replacement-link email; terms only linked while accepting is off", () => {
    const l = partnerWelcomeLines({ ...BASE, hadLogin: true, termsAccepting: false, terms: { shareBps: 1250, shareMonths: 12 } });
    expect(l.subject).toBe("Your new AwaazDo partner sign-in link");
    expect(l.intro).toContain("Any earlier sign-in link no longer works.");
    expect(l.facts[1]).toBe("Your share: 12.5% for 12 months");
    expect(l.terms).toBe("The partner terms are at https://awaazdo.store/partner-terms.");
  });
});

describe("sendPartnerWelcomeEmail", () => {
  const fetchMock = vi.fn();
  const INPUT = {
    to: "asha@example.test",
    name: "Asha <b>Rao</b>",
    lines: partnerWelcomeLines(BASE),
    signInUrl: BASE.signInUrl,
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

  it("sends text and HTML bodies with the sign-in link, the facts and the warning, HTML-escaped", async () => {
    await expect(sendPartnerWelcomeEmail(INPUT)).resolves.toEqual({ delivered: true });
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string);
    expect(body.to).toEqual(["asha@example.test"]);
    expect(body.subject).toBe(INPUT.lines.subject);
    expect(body.labels).toEqual(["partner-welcome", "transactional"]);
    for (const part of [body.text, body.html]) {
      expect(part).toContain(BASE.signInUrl);
      expect(part).toContain("https://awaazdo.store/go/asha-rao");
      expect(part).toContain("10% for as long as the store pays");
    }
    expect(body.text).toContain("Namaste Asha <b>Rao</b>,");
    expect(body.html).toContain("Asha &lt;b&gt;Rao&lt;/b&gt;");
    expect(body.html).not.toContain("<b>Rao</b>");
    expect(body.html).toContain("don&#39;t forward it");
  });

  it("never logs the address in full or the sign-in link; a refused send is delivered: false", async () => {
    const spies = [vi.spyOn(logger, "info"), vi.spyOn(logger, "warn"), vi.spyOn(logger, "error")];
    fetchMock.mockResolvedValue(new Response("nope", { status: 500 }));
    await expect(sendPartnerWelcomeEmail(INPUT)).resolves.toEqual({ delivered: false });
    vi.stubEnv("AGENTMAIL_API_KEY", "");
    await expect(sendPartnerWelcomeEmail(INPUT)).resolves.toEqual({ delivered: false });
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    expect(logged).not.toContain("asha@example.test");
    expect(logged).not.toContain("tok_secret_123");
  });
});
