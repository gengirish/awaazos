import { describe, expect, it } from "vitest";

import { parsePipelineStatus } from "@/lib/demo-pipeline-filter";

describe("parsePipelineStatus", () => {
  it("reads each tile's value", () => {
    expect(parsePipelineStatus({ status: "built" })).toBe("built");
    expect(parsePipelineStatus({ status: "sent" })).toBe("sent");
    expect(parsePipelineStatus({ status: "expired" })).toBe("expired");
    expect(parsePipelineStatus({ status: "claimed" })).toBe("claimed");
  });

  it("ignores a missing, unknown, differently cased or repeated value", () => {
    expect(parsePipelineStatus({})).toBeNull();
    expect(parsePipelineStatus({ status: "" })).toBeNull();
    expect(parsePipelineStatus({ status: "archived" })).toBeNull();
    expect(parsePipelineStatus({ status: "invite_sent" })).toBeNull();
    expect(parsePipelineStatus({ status: "Sent" })).toBeNull();
    expect(parsePipelineStatus({ status: ["sent", "built"] })).toBeNull();
  });

  it("leaves the other params alone", () => {
    expect(parsePipelineStatus({ status: "sent", view: "all", show: "archived" })).toBe("sent");
  });
});
