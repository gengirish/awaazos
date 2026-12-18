import { describe, expect, it } from "vitest";

import { MAX_NOMINEES, NOMINEE_MESSAGES, isBlankNominee } from "@/lib/data-nominee";
import { nomineeListSchema } from "@/lib/data-nominee-schema";

const OWN = "Owner@Example.com";
const parse = (nominees: unknown[]) => nomineeListSchema(OWN).safeParse({ nominees });

describe("nomineeListSchema", () => {
  it("keeps a name with an email, a phone, or both, cleaned", () => {
    const r = parse([
      { name: "  Asha   Rao ", email: " Asha@Example.COM ", phone: "" },
      { name: "Ravi", email: "", phone: "98765 43210" },
      { name: "Meena", email: "meena@example.com", phone: "+91 91234-56789" },
    ]);
    expect(r.success).toBe(true);
    expect(r.data).toEqual([
      { name: "Asha Rao", email: "asha@example.com", phone: null },
      { name: "Ravi", email: null, phone: "+919876543210" },
      { name: "Meena", email: "meena@example.com", phone: "+919123456789" },
    ]);
  });

  it("drops blank rows and accepts an empty list (removes them all)", () => {
    const r = parse([{ name: "", email: " ", phone: "" }]);
    expect(r.success).toBe(true);
    expect(r.data).toEqual([]);
    expect(parse([]).data).toEqual([]);
  });

  it("needs a name and a way to reach them, with the row index in the path", () => {
    const r = parse([
      { name: "", email: "", phone: "" },
      { name: "", email: "x@example.com", phone: "" },
      { name: "No contact", email: "", phone: "" },
    ]);
    expect(r.success).toBe(false);
    const issues = r.error!.issues.map((i) => [i.path.join("."), i.message]);
    expect(issues).toContainEqual(["nominees.1.name", NOMINEE_MESSAGES.nameRequired]);
    expect(issues).toContainEqual(["nominees.2.email", NOMINEE_MESSAGES.contactRequired]);
  });

  it("refuses a bad email, a non-Indian or invalid number, and the person's own email", () => {
    const r = parse([
      { name: "A", email: "not-an-email", phone: "" },
      { name: "B", email: "", phone: "12345" },
      { name: "C", email: "", phone: "+44 7700 900123" },
    ]);
    expect(r.success).toBe(false);
    const issues = r.error!.issues.map((i) => [i.path.join("."), i.message]);
    expect(issues).toContainEqual(["nominees.0.email", NOMINEE_MESSAGES.emailInvalid]);
    expect(issues).toContainEqual(["nominees.1.phone", NOMINEE_MESSAGES.phoneInvalid]);
    expect(issues).toContainEqual(["nominees.2.phone", NOMINEE_MESSAGES.phoneInvalid]);
    const own = parse([{ name: "D", email: "owner@example.com", phone: "" }]);
    expect(own.error!.issues.map((i) => [i.path.join("."), i.message])).toEqual([
      ["nominees.0.email", NOMINEE_MESSAGES.notYourself],
    ]);
  });

  it(`allows at most ${MAX_NOMINEES}`, () => {
    const one = { name: "N", email: "", phone: "9876543210" };
    expect(parse(Array.from({ length: MAX_NOMINEES }, () => one)).success).toBe(true);
    const r = parse(Array.from({ length: MAX_NOMINEES + 1 }, () => one));
    expect(r.success).toBe(false);
    expect(r.error!.issues[0].message).toBe(NOMINEE_MESSAGES.tooMany);
  });

  it("refuses a name over the limit", () => {
    const r = parse([{ name: "x".repeat(81), email: "a@example.com", phone: "" }]);
    expect(r.success).toBe(false);
    expect(r.error!.issues[0].message).toBe(NOMINEE_MESSAGES.nameTooLong);
  });
});

describe("isBlankNominee", () => {
  it("is true only when every field is empty or spaces", () => {
    expect(isBlankNominee({ name: " ", email: "", phone: "" })).toBe(true);
    expect(isBlankNominee({ name: "", email: "", phone: "9" })).toBe(false);
  });
});
