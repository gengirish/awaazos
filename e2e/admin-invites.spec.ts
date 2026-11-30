import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";

import { CAN_SET_BILLING, setPlatformRole, userByEmail } from "./helpers/billing-db";
import { CONTEXT_OPTIONS, E2E_PASSWORD, createVendorSession, registerVendor } from "./helpers/vendor";

/**
 * Platform admin invites (lib/admin-invites.ts): the one path in the app that
 * hands out a platform role. A SUPER_ADMIN makes a one-time link; the invitee
 * either creates an account with it or, signed in as the invited email,
 * accepts it. A link for someone else, a used link and a voided link all
 * answer like a dead one, and nobody below SUPER_ADMIN can invite or remove.
 *
 * The SUPER_ADMIN is set in the database (nothing in the app grants it), so
 * this runs against a local throwaway Postgres only.
 */

const JSON_HEADERS = { "Content-Type": "application/json" };

type Invite = { id: string; invite_url: string; expires_at: string };

function freshEmail(label: string): string {
  return `e2e-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}

/** The token is the last path segment of `/admin-invite/<token>`. */
function inviteToken(invite: Invite): string {
  return new URL(invite.invite_url).pathname.split("/").pop()!;
}

function invitePath(invite: Invite): string {
  return `/admin-invite/${inviteToken(invite)}`;
}

async function superAdminSession(page: Page, request: APIRequestContext, label: string) {
  const creds = await createVendorSession(page, request, label);
  await setPlatformRole(creds.email, "SUPER_ADMIN");
  return creds;
}

async function invite(page: Page, email: string, role: "ADMIN" | "SALES" = "ADMIN"): Promise<Invite> {
  const res = await page.request.post("/api/admin/admins/invites", { data: { email, role }, headers: JSON_HEADERS });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { data: Invite }).data;
}

/** A browser with no session, as the person the link was sent to. */
async function anonymousPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext(CONTEXT_OPTIONS);
  return ctx.newPage();
}

async function expectDeadLink(page: Page, inv: Invite) {
  await page.goto(invitePath(inv));
  await expect(page.getByRole("heading", { name: "Invalid or expired link" })).toBeVisible();
  const redeem = await page.request.post("/api/admin-invite", {
    data: { token: inviteToken(inv), name: "Someone", password: E2E_PASSWORD },
    headers: JSON_HEADERS,
  });
  expect(redeem.status()).toBe(400);
  expect(await redeem.json()).toEqual({ error: "invalid_or_expired" });
}

test.describe("platform admin invites", () => {
  test.skip(!CAN_SET_BILLING, "needs a local throwaway database to make a SUPER_ADMIN");

  test("a new invitee creates their account from the link, and the link works once", async ({
    page,
    request,
    browser,
  }) => {
    test.slow();
    await superAdminSession(page, request, "invite-super");
    const email = freshEmail("invitee");
    const inv = await invite(page, email, "ADMIN");

    const invitee = await anonymousPage(browser);
    await invitee.goto(invitePath(inv));
    await expect(invitee.getByRole("heading", { name: "Join the outreach team" })).toBeVisible();
    await expect(invitee.getByText(email)).toBeVisible();
    await invitee.getByLabel("Your name").fill("E2E Invitee");
    await invitee.getByLabel("Password", { exact: true }).fill(E2E_PASSWORD);
    await invitee.getByLabel("Confirm password").fill(E2E_PASSWORD);
    await invitee.getByRole("button", { name: "Create my account" }).click();
    await invitee.waitForURL((u) => !u.pathname.startsWith("/admin-invite"), { timeout: 45_000 });

    expect((await userByEmail(email))?.role).toBe("ADMIN");
    // Signed in as an ADMIN: the ADMIN pages open, the SUPER_ADMIN ones stay hidden.
    expect((await invitee.goto("/admin/metrics"))?.status()).toBe(200);
    expect((await invitee.goto("/admin/admins"))?.status()).toBe(404);

    await expectDeadLink(await anonymousPage(browser), inv);
    await invitee.context().close();
  });

  test("a link sent to someone else answers like a dead link and promotes nobody", async ({
    page,
    request,
    browser,
  }) => {
    test.slow();
    await superAdminSession(page, request, "invite-super-other");
    const invitedEmail = freshEmail("invited");
    const inv = await invite(page, invitedEmail);

    // A store owner who got hold of the link.
    const otherPage = await anonymousPage(browser);
    const other = await createVendorSession(otherPage, otherPage.request, "invite-interloper");
    await otherPage.goto(invitePath(inv));
    await expect(otherPage.getByRole("heading", { name: "This invite is for another account" })).toBeVisible();

    const accept = await otherPage.request.post("/api/admin-invite/accept", {
      data: { token: inviteToken(inv) },
      headers: JSON_HEADERS,
    });
    expect(accept.status()).toBe(400);
    expect(await accept.json()).toEqual({ error: "invalid_or_expired" });
    expect((await userByEmail(other.email))?.role).toBe("USER");
    expect((await otherPage.goto("/admin/metrics"))?.status()).toBe(404);

    // The refused attempt did not burn the link: the invited person can still use it.
    const redeem = await otherPage.request.post("/api/admin-invite", {
      data: { token: inviteToken(inv), name: "Invited", password: E2E_PASSWORD },
      headers: JSON_HEADERS,
    });
    expect(redeem.status(), await redeem.text()).toBe(200);
    expect((await userByEmail(invitedEmail))?.role).toBe("ADMIN");
    await otherPage.context().close();
  });

  test("a signed-in store owner accepts an invite sent to their own email", async ({ page, request, browser }) => {
    test.slow();
    await superAdminSession(page, request, "invite-super-accept");

    const ownerPage = await anonymousPage(browser);
    const owner = await createVendorSession(ownerPage, ownerPage.request, "invite-owner");
    const inv = await invite(page, owner.email, "SALES");

    await ownerPage.goto(invitePath(inv));
    await ownerPage.getByRole("button", { name: "Accept invite" }).click();
    await ownerPage.waitForURL((u) => !u.pathname.startsWith("/admin-invite"), { timeout: 45_000 });

    expect((await userByEmail(owner.email))?.role).toBe("SALES");
    expect((await ownerPage.goto("/admin/earnings"))?.status()).toBe(200);
    expect((await ownerPage.goto("/admin/metrics"))?.status()).toBe(404);
    // Their own store is untouched.
    expect((await ownerPage.request.get("/api/vendor")).status()).toBe(200);

    await expectDeadLink(ownerPage, inv);
    await ownerPage.context().close();
  });

  test("a new invite voids the earlier link, and a revoked link is dead", async ({ page, request, browser }) => {
    await superAdminSession(page, request, "invite-super-void");
    const email = freshEmail("reinvited");
    const first = await invite(page, email);
    const second = await invite(page, email);

    const anon = await anonymousPage(browser);
    await expectDeadLink(anon, first);

    const revoked = await page.request.delete(`/api/admin/admins/invites/${second.id}`);
    expect(revoked.status()).toBe(200);
    expect(await revoked.json()).toEqual({ success: true });
    await expectDeadLink(anon, second);
    expect(await userByEmail(email)).toBeNull();

    // Revoking twice, or an id that never existed, is a plain 404.
    expect((await page.request.delete(`/api/admin/admins/invites/${second.id}`)).status()).toBe(404);
    expect((await page.request.delete("/api/admin/admins/invites/not-a-real-id")).status()).toBe(404);
    await anon.context().close();
  });

  test("only a SUPER_ADMIN invites or removes, never themselves or another SUPER_ADMIN", async ({
    page,
    request,
    browser,
  }) => {
    test.slow();
    const superCreds = await superAdminSession(page, request, "invite-super-remove");
    const superId = (await userByEmail(superCreds.email))!.id;

    const otherSuper = await registerVendor(request, "invite-other-super");
    await setPlatformRole(otherSuper.email, "SUPER_ADMIN");
    const otherSuperId = (await userByEmail(otherSuper.email))!.id;

    const adminPage = await anonymousPage(browser);
    const admin = await createVendorSession(adminPage, adminPage.request, "invite-plain-admin");
    await setPlatformRole(admin.email, "ADMIN");
    const adminId = (await userByEmail(admin.email))!.id;

    // An ADMIN gets the same 404 as a stranger on every SUPER_ADMIN route.
    const adminInvite = await adminPage.request.post("/api/admin/admins/invites", {
      data: { email: freshEmail("by-admin") },
      headers: JSON_HEADERS,
    });
    expect(adminInvite.status()).toBe(404);
    expect((await adminPage.request.delete(`/api/admin/admins/${otherSuperId}`)).status()).toBe(404);
    expect((await userByEmail(otherSuper.email))?.role).toBe("SUPER_ADMIN");

    // Inviting someone who already outranks the invite changes nothing.
    const already = await page.request.post("/api/admin/admins/invites", {
      data: { email: otherSuper.email, role: "ADMIN" },
      headers: JSON_HEADERS,
    });
    expect(already.status()).toBe(409);

    const self = await page.request.delete(`/api/admin/admins/${superId}`);
    expect(self.status()).toBe(409);
    expect((await page.request.delete(`/api/admin/admins/${otherSuperId}`)).status()).toBe(404);
    expect((await userByEmail(otherSuper.email))?.role).toBe("SUPER_ADMIN");

    // Removing the ADMIN takes effect on their very next request.
    expect((await adminPage.goto("/admin/metrics"))?.status()).toBe(200);
    const removed = await page.request.delete(`/api/admin/admins/${adminId}`);
    expect(removed.status()).toBe(200);
    expect((await userByEmail(admin.email))?.role).toBe("USER");
    expect((await adminPage.goto("/admin/metrics"))?.status()).toBe(404);
    // Removing a USER again is a 404, not a demotion of anything.
    expect((await page.request.delete(`/api/admin/admins/${adminId}`)).status()).toBe(404);
    await adminPage.context().close();
  });
});
