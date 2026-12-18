import { describe, expect, it } from "vitest";

import {
  ACCOUNT_DELETE_WORD,
  CANCELLABLE_SUBSCRIPTION_STATUSES,
  confirmPhraseMatches,
  deletionConfirmPhrase,
  deletionSummary,
  storeNameList,
} from "@/lib/account-deletion";

const sam = { id: "v1", name: "Sam Store" };
const moti = { id: "v2", name: "Moti Lane" };

describe("deletionConfirmPhrase", () => {
  it("asks for the first store's name", () => {
    expect(deletionConfirmPhrase([sam, moti])).toBe("Sam Store");
  });

  it("asks for the word delete when no store goes", () => {
    expect(deletionConfirmPhrase([])).toBe(ACCOUNT_DELETE_WORD);
  });

  it("falls back to delete for a store with a blank name", () => {
    expect(deletionConfirmPhrase([{ id: "v3", name: "   " }])).toBe(ACCOUNT_DELETE_WORD);
  });
});

describe("confirmPhraseMatches", () => {
  it("ignores case and extra spaces", () => {
    expect(confirmPhraseMatches("  sam   STORE ", "Sam Store")).toBe(true);
  });

  it("refuses anything else", () => {
    expect(confirmPhraseMatches("Sam Stor", "Sam Store")).toBe(false);
    expect(confirmPhraseMatches("", "Sam Store")).toBe(false);
    expect(confirmPhraseMatches("", "")).toBe(false);
  });
});

describe("deletionSummary", () => {
  it("names every store that goes", () => {
    expect(storeNameList([sam, moti, { id: "v3", name: "Third" }])).toBe("Sam Store, Moti Lane and Third");
    const text = deletionSummary([sam, moti]);
    expect(text).toContain("Sam Store and Moti Lane");
    expect(text).toContain("can't be undone");
  });

  it("says the store stays when another owner keeps it", () => {
    expect(deletionSummary([])).toContain("Your store stays");
  });
});

describe("CANCELLABLE_SUBSCRIPTION_STATUSES", () => {
  it("cancels every state that can still charge, and none that can't", () => {
    for (const s of ["created", "authenticated", "active", "pending", "halted", "paused"]) {
      expect(CANCELLABLE_SUBSCRIPTION_STATUSES.has(s), s).toBe(true);
    }
    for (const s of ["cancelled", "completed", "expired"]) {
      expect(CANCELLABLE_SUBSCRIPTION_STATUSES.has(s), s).toBe(false);
    }
  });
});
