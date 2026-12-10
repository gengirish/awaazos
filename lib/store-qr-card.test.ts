import { describe, expect, it } from "vitest";

import { QR_CARD_SIZE, storeQrCardFileName, storeQrCardPath, storeQrDisplayUrl } from "./store-qr-card";

describe("store QR card", () => {
  it("lives under the store's own path, slug encoded", () => {
    expect(storeQrCardPath("sam-store")).toBe("/s/sam-store/qr-card");
    expect(storeQrCardPath("a b")).toBe("/s/a%20b/qr-card");
  });

  it("is saved as <slug>-qr.png", () => {
    expect(storeQrCardFileName("sam-store")).toBe("sam-store-qr.png");
  });

  it("writes the link without its scheme or a trailing slash", () => {
    expect(storeQrDisplayUrl("https://awaazdo.store/s/sam-store")).toBe("awaazdo.store/s/sam-store");
    expect(storeQrDisplayUrl("http://localhost:3000/s/x/")).toBe("localhost:3000/s/x");
    expect(storeQrDisplayUrl("not a url")).toBe("not a url");
  });

  it("is a 4:5 portrait, the shape the share sheet reserves", () => {
    expect(QR_CARD_SIZE.width * 5).toBe(QR_CARD_SIZE.height * 4);
  });
});
