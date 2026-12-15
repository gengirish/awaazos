import { describe, expect, it } from "vitest";

import {
  GRIEVANCE_ACK_HOURS,
  GRIEVANCE_ANSWER_DAYS,
  GRIEVANCE_EMAIL,
  GRIEVANCE_OFFICER_TITLE,
  SUPPORT_EMAIL,
} from "@/lib/business-contact";

describe("DPDP grievance contact", () => {
  it("is a role reached through the support inbox (decided 2026-12-15)", () => {
    expect(GRIEVANCE_OFFICER_TITLE).toBe("Grievance Officer");
    expect(GRIEVANCE_EMAIL).toBe(SUPPORT_EMAIL);
  });

  it("promises times inside what the DPDP Rules allow", () => {
    expect(GRIEVANCE_ACK_HOURS).toBe(72);
    expect(GRIEVANCE_ANSWER_DAYS).toBe(30);
    // The Rules' ceiling for resolving a grievance.
    expect(GRIEVANCE_ANSWER_DAYS).toBeLessThanOrEqual(90);
  });
});
