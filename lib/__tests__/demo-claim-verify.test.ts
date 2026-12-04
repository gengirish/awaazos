import { describe, expect, it } from "vitest";

import {
  attemptsLeft,
  atHandle,
  generateInstagramCode,
  generateOtp,
  INSTAGRAM_CODE_ALPHABET,
  INSTAGRAM_CODE_TTL_MS,
  isClaimableStoreBuilderDemo,
  isClaimMethod,
  isSendableWhatsapp,
  maskedWhatsapp,
  MAX_CODE_ATTEMPTS,
  methodAvailability,
  normaliseInstagramCode,
  normaliseOtp,
  OTP_TTL_MS,
  ttlFor,
  VERIFIED_CLAIM_WINDOW_MS,
  verificationState,
} from "@/lib/demo-claim-verify";

const NOW = new Date("2026-12-04T10:00:00Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);

describe("codes", () => {
  it("OTP is six digits and varies", () => {
    const codes = new Set(Array.from({ length: 50 }, () => generateOtp()));
    for (const c of codes) expect(c).toMatch(/^\d{6}$/);
    expect(codes.size).toBeGreaterThan(40);
  });

  it("OTP keeps leading zeros", () => {
    expect(generateOtp((buf) => buf.fill(0))).toBe("000000");
  });

  it("Instagram code is AWZ- plus six unambiguous characters", () => {
    for (let i = 0; i < 50; i++) {
      const c = generateInstagramCode();
      expect(c).toMatch(/^AWZ-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/);
    }
    expect(INSTAGRAM_CODE_ALPHABET).not.toMatch(/[01OIL]/);
  });

  it("normalises a typed OTP", () => {
    expect(normaliseOtp(" 042 917 ")).toBe("042917");
    expect(normaliseOtp("042-917")).toBe("042917");
    expect(normaliseOtp("04291")).toBeNull();
    expect(normaliseOtp("04291a")).toBeNull();
    expect(normaliseOtp("0429170")).toBeNull();
  });

  it("normalises a pasted Instagram code", () => {
    expect(normaliseInstagramCode("awz-7k3qxp")).toBe("AWZ-7K3QXP");
    expect(normaliseInstagramCode(" AWZ 7K3QXP ")).toBe("AWZ-7K3QXP");
    expect(normaliseInstagramCode("7k3qxp")).toBe("AWZ-7K3QXP");
    expect(normaliseInstagramCode("AWZ-7K3QX0")).toBeNull(); // 0 is not in the alphabet
    expect(normaliseInstagramCode("AWZ-7K3QX")).toBeNull();
    expect(normaliseInstagramCode("")).toBeNull();
  });

  it("knows its methods and their lifetimes", () => {
    expect(isClaimMethod("whatsapp_otp")).toBe(true);
    expect(isClaimMethod("instagram_code")).toBe(true);
    expect(isClaimMethod("sms")).toBe(false);
    expect(ttlFor("whatsapp_otp")).toBe(OTP_TTL_MS);
    expect(OTP_TTL_MS).toBe(10 * 60_000);
    expect(ttlFor("instagram_code")).toBe(INSTAGRAM_CODE_TTL_MS);
    expect(INSTAGRAM_CODE_TTL_MS).toBe(48 * 3600_000);
  });
});

describe("verificationState", () => {
  const base = { attempts: 0, expiresAt: later(OTP_TTL_MS), verifiedAt: null, usedAt: null };

  it("pending until expiry", () => {
    expect(verificationState(base, NOW)).toBe("pending");
    expect(verificationState(base, later(OTP_TTL_MS))).toBe("expired");
  });

  it("locks at the attempt limit", () => {
    expect(verificationState({ ...base, attempts: MAX_CODE_ATTEMPTS - 1 }, NOW)).toBe("pending");
    expect(verificationState({ ...base, attempts: MAX_CODE_ATTEMPTS }, NOW)).toBe("locked");
    expect(attemptsLeft({ attempts: 3 })).toBe(2);
    expect(attemptsLeft({ attempts: 9 })).toBe(0);
  });

  it("verified for the claim window, whatever the code's own expiry", () => {
    const v = { ...base, expiresAt: NOW, verifiedAt: NOW };
    expect(verificationState(v, later(OTP_TTL_MS * 2))).toBe("verified");
    expect(verificationState(v, later(VERIFIED_CLAIM_WINDOW_MS))).toBe("expired");
  });

  it("used beats everything", () => {
    expect(verificationState({ ...base, verifiedAt: NOW, usedAt: NOW }, NOW)).toBe("used");
  });
});

describe("masking", () => {
  it("shows at most the last four digits", () => {
    expect(maskedWhatsapp("3210")).toBe("•••• 3210");
    expect(maskedWhatsapp("+919876543210")).toBe("•••• 3210");
    expect(maskedWhatsapp(null)).toBe("the store’s WhatsApp number");
    expect(maskedWhatsapp("12")).toBe("the store’s WhatsApp number");
  });

  it("formats a handle", () => {
    expect(atHandle("prankiesbakery")).toBe("@prankiesbakery");
    expect(atHandle("@@x")).toBe("@x");
    expect(atHandle(null)).toBe("");
  });
});

describe("methodAvailability", () => {
  const store = { whatsappNumber: "+919999912345", instagramHandle: "prankies" };
  const on = { otpSenderAvailable: true, ourInstagramHandle: "awaazdo" };

  it("both on", () => {
    expect(methodAvailability(store, on).map((m) => m.available)).toEqual([true, true]);
  });

  it("WhatsApp needs a mobile number and a configured sender", () => {
    expect(isSendableWhatsapp("+919999912345")).toBe(true);
    expect(isSendableWhatsapp("+911234567890")).toBe(false); // not a mobile
    expect(isSendableWhatsapp("9999912345")).toBe(false); // not E.164
    const noNumber = methodAvailability({ ...store, whatsappNumber: null }, on)[0]!;
    expect(noNumber).toMatchObject({ method: "whatsapp_otp", available: false });
    const noSender = methodAvailability(store, { ...on, otpSenderAvailable: false })[0]!;
    expect(noSender.available).toBe(false);
    expect(noSender.reason).toMatch(/switched on/);
  });

  it("Instagram needs the store's handle and our account", () => {
    expect(methodAvailability({ ...store, instagramHandle: null }, on)[1]!.available).toBe(false);
    expect(methodAvailability(store, { ...on, ourInstagramHandle: null })[1]!.available).toBe(false);
  });
});

describe("isClaimableStoreBuilderDemo", () => {
  const v = { isDemo: true, isActive: true, demoExpiresAt: later(3600_000) };
  it("live store-builder demo store only", () => {
    expect(isClaimableStoreBuilderDemo(v, NOW)).toBe(true);
    expect(isClaimableStoreBuilderDemo({ ...v, demoExpiresAt: null }, NOW)).toBe(false); // outreach demo
    expect(isClaimableStoreBuilderDemo({ ...v, demoExpiresAt: NOW }, NOW)).toBe(false); // lapsed
    expect(isClaimableStoreBuilderDemo({ ...v, isDemo: false }, NOW)).toBe(false); // claimed
    expect(isClaimableStoreBuilderDemo({ ...v, isActive: false }, NOW)).toBe(false);
  });
});
