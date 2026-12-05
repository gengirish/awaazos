import { describe, expect, it } from "vitest";

import { adminInitials, isActiveAdminHref, visibleAdminNav } from "@/lib/admin-nav";

const hrefs = (role: Parameters<typeof visibleAdminNav>[0]) => visibleAdminNav(role).flatMap((g) => g.items.map((i) => i.href));

describe("visibleAdminNav", () => {
  it("shows SUPER_ADMIN all 15 links, each once", () => {
    const all = hrefs("SUPER_ADMIN");
    expect(all).toHaveLength(15);
    expect(new Set(all).size).toBe(15);
  });

  it("matches the page guards for ADMIN", () => {
    expect(hrefs("ADMIN")).toEqual([
      "/admin",
      "/admin/metrics",
      "/admin/demo-stores",
      "/admin/demo-claims",
      "/admin/store-builder",
      "/admin/communities",
      "/admin/pricing",
      "/admin/bets",
      "/admin/mcp-keys",
    ]);
  });

  it("matches the page guards for SALES", () => {
    expect(hrefs("SALES")).toEqual([
      "/admin",
      "/admin/demo-stores",
      "/admin/store-builder",
      "/admin/earnings",
      "/admin/mcp-keys",
    ]);
  });

  it("shows USER nothing", () => {
    expect(visibleAdminNav("USER")).toEqual([]);
  });

  it("never returns an empty group", () => {
    for (const role of ["SUPER_ADMIN", "ADMIN", "SALES", "USER"] as const) {
      for (const g of visibleAdminNav(role)) expect(g.items.length).toBeGreaterThan(0);
    }
  });
});

describe("isActiveAdminHref", () => {
  it.each([
    ["/admin", "/admin", true],
    ["/admin", "/admin/metrics", false],
    ["/admin/metrics", "/admin/metrics", true],
    ["/admin/vendors", "/admin/vendors/abc/support", true],
    ["/admin/demo-stores", "/admin/demo-stores/new", true],
    ["/admin/demo-stores", "/admin/demo-storesX", false],
    ["/admin/demo-stores", "/admin/demo-claims", false],
  ])("%s on %s → %s", (href, pathname, expected) => {
    expect(isActiveAdminHref(href, pathname)).toBe(expected);
  });
});

describe("adminInitials", () => {
  it.each([
    ["Girish Hiremath", "GH"],
    ["girish", "G"],
    ["a@b.com", "A"],
    ["ravi.kumar@x.com", "RK"],
    ["Anna Maria Lopez", "AM"],
    ["", ""],
  ])("%s → %s", (input, expected) => {
    expect(adminInitials(input)).toBe(expected);
  });
});
