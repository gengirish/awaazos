import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { authConfig, isPublicPath, isSignedInSection, SIGNED_IN_SECTIONS, signInRedirectUrl } from "@/lib/auth.config";
import { safeCallbackPath } from "@/lib/home";

/**
 * Middleware's `authorized()` (lib/auth.config.ts) sorts every path three ways: public, a section
 * of the signed-in app (signed out → /sign-in), or neither, which the router answers (an unknown
 * URL is a real 404, not a sign-in redirect).
 */

const APP_DIR = path.join(process.cwd(), "app");

function hasRoute(dir: string): boolean {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (hasRoute(full)) return true;
    } else if (/^(page|route)\.(tsx|ts)$/.test(name)) {
      return true;
    }
  }
  return false;
}

/** First URL segment of every folder under app/ that holds a page or route; route groups are see-through. */
function topLevelSegments(dir: string = APP_DIR): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (!statSync(full).isDirectory() || name.startsWith("_")) continue;
    if (name.startsWith("(") && name.endsWith(")")) {
      out.push(...topLevelSegments(full));
    } else if (hasRoute(full)) {
      out.push(name);
    }
  }
  return out;
}

type Authorized = (params: { auth: unknown; request: unknown }) => unknown;
const authorized = authConfig.callbacks.authorized as unknown as Authorized;

function request(pathname: string, method = "GET") {
  const url = new URL(`http://localhost:3000${pathname}`);
  return { nextUrl: url, method, headers: new Headers({ host: "localhost:3000" }) };
}

const SIGNED_IN = { user: { id: "u1", role: "USER" } };

describe("every top-level app folder is public, signed-in or the API", () => {
  const segments = topLevelSegments();

  it("finds the app's sections", () => {
    expect(segments).toEqual(expect.arrayContaining(["pos", "admin", "s", "api", "home"]));
  });

  it.each(segments)("/%s is classified", (segment) => {
    const known =
      segment === "api" ||
      SIGNED_IN_SECTIONS.has(segment) ||
      isPublicPath(`/${segment}`) ||
      isPublicPath(`/${segment}/x`);
    expect(known, `add /${segment} to SIGNED_IN_SECTIONS or isPublicPath in lib/auth.config.ts`).toBe(true);
  });

  it.each([...SIGNED_IN_SECTIONS])("signed-in section /%s still exists and is not also public", (segment) => {
    expect(segments).toContain(segment);
    expect(isPublicPath(`/${segment}`)).toBe(false);
  });

  it("knows the app/ folder it walks", () => {
    expect(existsSync(path.join(APP_DIR, "(vendor)"))).toBe(true);
  });
});

describe("authorized() for a signed-out visitor", () => {
  it.each(["/nonexistent-page-xyz", "/llms.txt", "/wp-login.php", "/sign-in-old", "/s"])(
    "%s falls through to the router (404), no sign-in redirect",
    (p) => {
      expect(isSignedInSection(p)).toBe(false);
      expect(authorized({ auth: null, request: request(p) })).toBe(true);
    },
  );

  it.each(["/pos", "/menu", "/orders?drop=x", "/settings/billing", "/drops/abc/prep", "/onboarding", "/admin/metrics", "/home", "/receipts/AWZ-1", "/approve/ckabc123def456ghi789jkl0", "/partner", "/partner/statement"])(
    "%s goes to /sign-in and comes back to the same path and query",
    (p) => {
      const res = authorized({ auth: null, request: request(p) });
      expect(res).toBeInstanceOf(Response);
      expect((res as Response).status).toBe(307);
      const to = new URL((res as Response).headers.get("location") ?? "");
      expect(to.origin + to.pathname).toBe("http://localhost:3000/sign-in");
      const callbackUrl = to.searchParams.get("callbackUrl");
      expect(callbackUrl).toBe(p);
      // The regression: sign-in must accept it, not fall back to home.
      expect(safeCallbackPath(callbackUrl)).toBe(p);
    },
  );

  it("keeps an encoded query intact through the round trip", () => {
    const to = new URL(signInRedirectUrl(new URL("https://awaazdo.store/orders?drop=a%26b&tab=paid")));
    expect(to.toString().startsWith("https://awaazdo.store/sign-in?callbackUrl=")).toBe(true);
    expect(to.searchParams.get("callbackUrl")).toBe("/orders?drop=a%26b&tab=paid");
  });

  it.each(["/", "/pricing", "/contact", "/try", "/offer", "/try/keep/some-store", "/try/edit/some-store", "/try/share/some-store", "/v/orders_scattered", "/s/some-store", "/s/some-store/p/item1", "/preview/d0123456789abcdef01234567.tok", "/robots.txt", "/sitemap.xml", "/sign-in", "/partner-invite/abcdefghijklmnopqrstuvwx", "/partner-terms"])(
    "%s is public",
    (p) => {
      expect(authorized({ auth: null, request: request(p) })).toBe(true);
    },
  );

  it("lets API routes through so handlers answer JSON 401", () => {
    expect(authorized({ auth: null, request: request("/api/menu") })).toBe(true);
    expect(authorized({ auth: null, request: request("/api/no-such-route") })).toBe(true);
  });

  it("matches a section by whole segment only", () => {
    expect(isSignedInSection("/posters")).toBe(false);
    expect(isSignedInSection("/pos")).toBe(true);
    expect(isSignedInSection("/pos/")).toBe(true);
  });
});

describe("authorized() for a signed-in user", () => {
  it.each(["/pos", "/admin/metrics", "/nonexistent-page-xyz", "/", "/api/menu"])("%s is let through", (p) => {
    expect(authorized({ auth: SIGNED_IN, request: request(p) })).toBe(true);
  });
});
