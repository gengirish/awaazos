# Store-builder MCP: OAuth for claude.ai and ChatGPT

Status: phase 1 built (DCR, consent, tokens, revoke), 2026-12-06. The four open questions were decided on
2026-12-06 as proposed: SALES+ only, consent every time, redirect allowlist on, access 1 h / refresh 30 days
sliding. Phase 2 (CIMD, ChatGPT) built 2026-12-08; ChatGPT's live connector test is still to do.

## The problem

The store-builder MCP server (`/api/mcp`, `docs/STORE_BUILDER_MCP.md`) accepts only `Authorization: Bearer awzk_…`
API keys that a SALES+ user creates in `/admin/mcp-keys` and pastes into a client config. That works for clients
whose config file can carry a header (MCP SDK scripts, Inspector, Cursor, Claude Code). It does not work for:

- **claude.ai custom connectors** (web, Desktop, mobile, Cowork): the "Add custom connector" dialog takes a URL and
  runs OAuth; there is nowhere to paste a key.
- **ChatGPT connectors / apps**: same, OAuth only.

Both clients follow the MCP authorization spec (2025-11-25): the MCP server is an OAuth 2.1 *resource server*, and an
*authorization server* (AS) issues tokens after the user signs in and consents. We need to be that AS, using the
AwaazDo sign-in people already have.

## What the clients require (checked 2026-12-05)

From Claude's connector auth and troubleshooting pages, OpenAI's Apps SDK auth page and the MCP spec.

| | claude.ai | ChatGPT |
|---|---|---|
| Discovery | `401` + `WWW-Authenticate: Bearer resource_metadata="…"` (ignored on a 200). Fallback: `/.well-known/oauth-protected-resource/<mcp-path>`, then the root one | PRM at `/.well-known/oauth-protected-resource` or via the 401 header |
| PRM `resource` | Must equal the MCP URL as typed, path included; **only the first** `authorization_servers` entry is used | Must match the `resource` it sends, exactly |
| AS metadata | `/.well-known/oauth-authorization-server`, then `/.well-known/openid-configuration` | Either; needs `issuer`, `authorization_endpoint`, `token_endpoint`, `code_challenge_methods_supported: ["S256"]` |
| Client id | CIMD if `client_id_metadata_document_supported: true` **and** `none` in `token_endpoint_auth_methods_supported`; else DCR (`registration_endpoint`); DCR registers a new client per fresh connection | CIMD preferred (`https://chatgpt.com/oauth/client.json`, or `…/oauth/{callback_id}/client.json`); DCR supported, once per connection; a dead client → `invalid_client` for users |
| Redirect URI | `https://claude.ai/api/mcp/auth_callback`; Claude Code: `http://localhost:<any port>/callback`, `http://127.0.0.1:<any port>/callback` | `https://chatgpt.com/connector_platform_oauth_redirect` when the AS advertises `authorization_response_iss_parameter_supported: true`; else `https://chatgpt.com/connector/oauth/{callback_id}` |
| PKCE | S256 on every request | S256; an AS without it is unsupported |
| `resource` (RFC 8707) | Sent on authorize and token, canonical form (lowercase scheme/host, no trailing slash, path kept) | Sent on both; put it in the token audience and reject a wrong one |
| Client auth | Public client (`none`) | `none` or `private_key_jwt` for CIMD |
| Scopes | `scope` in the 401 header, else PRM `scopes_supported`; appends `offline_access` if the AS lists it | Requests `openid email profile` by default **if advertised** |
| Refresh | Rotate for public clients; return the new refresh token in the response that kills the old one; `invalid_grant` for a dead one; refreshes on 401 and up to 5 min before expiry | Not stated |
| Token endpoint | `application/x-www-form-urlencoded`; 10 s timeout (30 s on refresh) | Standard |
| Authorization response | Standard | Every response, errors too, carries `iss` equal to `issuer` byte for byte |
| Network | Public IPv4, egress `160.79.104.0/21`; cross-host 3xx on the MCP URL drops the `Authorization` header | Presents an mTLS client cert (optional to verify) |

Neither page states access- or refresh-token lifetimes; we choose them.

## Decisions (proposed)

1. **We run the AS inside the Next app.** Issuer `https://awaazdo.store`. Sign-in is our Auth.js session, so nobody
   gets a second account. The stack is locked (no Clerk), Auth.js is not an AS, and a hosted IdP (Auth0, WorkOS,
   Stytch) would mean syncing users and roles into it for a pilot of a few SALES users. The surface we need is small:
   authorization code + PKCE + refresh, public clients only, one scope.
2. **No new SDK dependency.** `@modelcontextprotocol/sdk`'s `server/auth` handlers are Express-only. We write Web
   `Request`/`Response` handlers and reuse only the SDK's zod schemas from `@modelcontextprotocol/sdk/shared/auth.js`
   (`OAuthMetadataSchema`, `OAuthProtectedResourceMetadataSchema`, `OAuthClientMetadataSchema`) to validate what we
   serve and accept.
3. **A connection is an `McpApiKey` row.** Consent creates (or reuses) one `McpApiKey` row with `kind = OAUTH` for
   that user and client. Its id becomes `Caller.apiKeyId`, so drafts, approvals bound to "the key that asked", daily
   caps and quotas work with no change in `service.ts` or below. Revoking the row in `/admin/mcp-keys` kills every token
   of that connection on the next call. One live connection per (user, client): reconnecting rotates tokens and keeps
   the id, so a pending approval still confirms.
4. **Opaque tokens, hashed, checked per call.** Access `awzo_` + 32 random bytes, refresh `awzr_` + 32 bytes; only
   SHA-256 stored. A DB read per MCP call is what API keys already do, and it keeps revocation and role demotion
   immediate (no JWT revocation list). Lifetimes: code 60 s single-use, access 1 h, refresh 30 days from last use,
   rotated on every use; reusing a spent refresh token revokes the whole family.
5. **Both registration paths, behind an allowlist.**
   - CIMD (both clients prefer it): fetch the client's metadata URL only on an allowlisted host
     (`MCP_OAUTH_CIMD_HOSTS`, default `claude.ai,chatgpt.com`), https only, public IPs only, 5 s, 10 KB, cached 24 h.
   - DCR (`POST /api/oauth/register`): accepts only redirect URIs on `MCP_OAUTH_REDIRECT_HOSTS` (default
     `claude.ai,chatgpt.com`) or RFC 8252 loopback (`http://localhost|127.0.0.1:<port>/…`). IP-rate-limited. A client
     that has ever been used is never expired (ChatGPT's `invalid_client` warning); one never used goes after 30 days
     (retention cron).
   - Open DCR is a phishing vector (anyone can register "Claude" with their own redirect); the allowlist and a consent
     screen that names the redirect host are the defence.
6. **Consent every time** (decided). The consent screen is rare (once per connection) and it is the only human step
   before a token exists; never auto-approve, even for a known client.
7. **SALES+ only, as today** (decided). Consent refuses `USER` with `access_denied`. Letting sellers connect their own
   Claude to build their own store is a different product decision (scopes, quotas, who approves) and stays out.
8. **Approval rules unchanged.** OAuth consent lets an agent *draft*; it never lets it *create a store*. Creating a
   store still needs the owner's click on `/approve/<id>` in their own signed-in session. The consent screen says so.
9. **No OIDC.** We don't advertise `openid`/`email`/`profile` (ChatGPT would request them) and issue no ID token.
   `scopes_supported: ["demo_store:create"]`. No `offline_access` either: we always issue a refresh token.
10. **API keys keep working.** `authenticateBearer` dispatches on the prefix: `awzk_` → key path, `awzo_` → OAuth path,
    anything else → the same 401.

## Endpoints

| Path | What |
|---|---|
| `GET /.well-known/oauth-protected-resource` and `…/api/mcp` | PRM: `resource: "https://awaazdo.store/api/mcp"`, `authorization_servers: ["https://awaazdo.store"]`, `scopes_supported`, `bearer_methods_supported: ["header"]`, `resource_name` |
| `GET /.well-known/oauth-authorization-server` | AS metadata: `issuer`, `authorization_endpoint` (`/oauth/authorize`), `token_endpoint`, `registration_endpoint`, `revocation_endpoint`, `response_types_supported: ["code"]`, `grant_types_supported: ["authorization_code","refresh_token"]`, `code_challenge_methods_supported: ["S256"]`, `token_endpoint_auth_methods_supported: ["none"]`, `client_id_metadata_document_supported: true`, `authorization_response_iss_parameter_supported: true`, `scopes_supported` |
| `GET /oauth/authorize` | Page. Signed-in section (sign-in redirect keeps the full query). Validates client, redirect URI, PKCE, `resource`, scope **before** showing anything; an invalid client or redirect URI shows an error page and never redirects. Shows the client name, redirect host, signed-in account, what it can do, "it cannot create a store without you approving on AwaazDo". Approve / Deny is a server action. Redirects with `code`, `state`, `iss` (and `error`, `state`, `iss` on deny). `frame-ancestors 'none'` |
| `POST /api/oauth/token` | Form-encoded. `authorization_code` (code, `code_verifier`, `redirect_uri`, `client_id`, `resource`) and `refresh_token`. Errors per RFC 6749 (`invalid_grant`, `invalid_client`, `invalid_request`). `Cache-Control: no-store` |
| `POST /api/oauth/register` | DCR, JSON (RFC 7591). Public clients only |
| `POST /api/oauth/revoke` | RFC 7009. Revokes the token's family; always 200 |
| `POST /api/mcp` | Unchanged, except a 401 now carries `WWW-Authenticate: Bearer resource_metadata="https://awaazdo.store/.well-known/oauth-protected-resource/api/mcp", scope="demo_store:create"` (plus `error="invalid_token"` when a token was sent); a missing scope is 403 `error="insufficient_scope"`. An OAuth token whose `resource` isn't the MCP URL is a 401 |

Metadata responses read no database and carry `Cache-Control: public, max-age=3600` and `Access-Control-Allow-Origin: *`
(browser clients such as the Inspector read them). The token, register and revoke routes answer CORS too.

## Data model (one migration, applied on Neon before merge)

- `McpApiKey`: `keyHash` becomes nullable (OAuth rows have none; Postgres unique allows many nulls); add
  `kind McpCredentialKind @default(API_KEY)` (`API_KEY | OAUTH`) and `oauthClientId String?` → `OAuthClient`;
  `@@unique([userId, oauthClientId])`. The 5-active-keys cap counts `API_KEY` rows only; OAuth connections get their own
  cap (10).
- `OAuthClient`: `id`, `clientId` (unique: `awzc_…` for DCR, the metadata URL for CIMD), `registration` (`DCR | CIMD`),
  `name`, `redirectUris String[]`, `clientUri?`, `logoUri?`, `metadataFetchedAt?`, `lastUsedAt?`, `createdAt`.
- `OAuthAuthorizationCode`: `codeHash` unique, `clientId`, `userId`, `redirectUri`, `codeChallenge`, `resource`,
  `scopes`, `expiresAt`, `usedAt?`. Using a code twice revokes the tokens it issued (RFC 6749 §4.1.2).
- `OAuthToken`: `tokenHash` unique, `kind` (`ACCESS | REFRESH`), `connectionId` → `McpApiKey` (cascade), `familyId`,
  `resource`, `scopes`, `expiresAt`, `revokedAt?`, `usedAt?` (refresh), `createdAt`.

**No timers.** Expiry is compared on read. `runStoreBuilderRetention` (daily cron, already running) deletes codes and
tokens past expiry, and DCR clients never used after 30 days.

## Code layout

- `lib/store-builder/oauth/` — pure: `pkce.ts` (S256 verify, verifier shape), `redirect.ts` (exact match;
  loopback any port), `resource.ts` (canonical MCP URL, compare), `metadata.ts` (both documents, built from
  `NEXT_PUBLIC_APP_URL`), `tokens.ts` (formats, hashing). Server: `clients-server.ts` (DCR + CIMD fetch with SSRF
  guard), `codes-server.ts`, `tokens-server.ts` (issue, rotate, reuse detection, revoke), `consent-server.ts`.
- `lib/store-builder/auth-server.ts` — `authenticateBearer` gains the `awzo_` branch, returns the same `Caller`.
- `lib/store-builder/mcp/http.ts` — the 401 header above; `WWW_AUTHENTICATE` becomes a function of the error.
- Routes: `app/.well-known/**/route.ts`, `app/oauth/authorize/page.tsx`, `app/api/oauth/{token,register,revoke}/route.ts`.
- `middleware.ts`: add `.well-known/` to the matcher exclusions (no Auth.js cookies, so the CDN caches them and
  discovery never wakes anything). `lib/auth.config.ts`: `oauth` joins `SIGNED_IN_SECTIONS`.
- `lib/robots.ts`: disallow `/oauth`. `/admin/mcp-keys`: lists OAuth connections ("Claude, connected 05/12/2026, last
  used …") beside keys, with Revoke.
- Rules: a "## OAuth" section in `.cursor/rules/store-builder.mdc` (globs gain `lib/store-builder/oauth/**`,
  `app/oauth/**`, `app/api/oauth/**`, `app/.well-known/**`), then `npm run sync:agent-rules`; a "Connect from
  claude.ai / ChatGPT" section in `docs/STORE_BUILDER_MCP.md`.

## Security checklist (each one gets a test)

- PKCE S256 only; `plain` and a missing challenge are refused.
- Redirect URI: exact string match against the registered list; loopback matches any port, nothing else is fuzzy.
  An unknown client or redirect URI never redirects (error page instead), so we are never an open redirector.
- Codes: 60 s, single use, bound to client, redirect URI, challenge, resource and user; replay revokes its tokens.
- Audience: every OAuth token carries `resource`; `/api/mcp` refuses a token for any other resource.
- Refresh rotation with reuse detection (family revoke). Role and revocation re-checked on every call, as for keys.
- `iss` on every authorization response; `state` passed back unchanged.
- Consent: server action (Next checks Origin), `frame-ancestors 'none'`, shows the redirect host.
- CIMD fetch: allowlisted https host, resolved addresses all public, no redirects, size and time capped.
- Rate limits (`makeLimiter`): register 10/h per IP, token 60/min per IP and per client, consent 30/min per user.
- Never logged: tokens, codes, verifiers, Authorization headers, full redirect URIs with query. Log client id and
  outcome only (`logger`).
- E2E auth sweep: `/api/oauth/` joins `PUBLIC` with the reason.

## Phases

**Phase 0, half a day: routing spike.** Confirm `app/.well-known/...` route handlers deploy on Next 15.5 / Vercel and
that the middleware exclusion works on prod; fallback is a `next.config` rewrite to `/api/well-known/*`. Confirm an
anonymous `POST /api/mcp` 401 reaches claude.ai from its egress range (nothing in front blocks it).

**Phase 1, one PR: DCR end to end.** Migration, metadata, DCR, consent, token (code + refresh), revoke, the
`awzo_` branch and 401 header, admin list. Done when: MCP Inspector's OAuth flow connects; a claude.ai custom connector
(Settings → Connectors → Add custom connector → `https://awaazdo.store/api/mcp`) connects and runs
draft → approval link → Approve on AwaazDo → confirm; revoking in `/admin/mcp-keys` stops it on the next call.

**Phase 2, one PR: CIMD and ChatGPT.** CIMD fetch and cache, allowlist env, ChatGPT developer-mode connector test with
the stable redirect URI, docs. Done when ChatGPT connects and runs the same flow.

**Later, separate decisions.** Sellers connecting their own assistant; listing in the Claude connector directory or
the ChatGPT app directory (review, privacy and support requirements); `private_key_jwt`; verifying ChatGPT's mTLS cert.

## Testing

- Vitest (pure): PKCE vectors, redirect matching (loopback ports, trailing slash, case), resource canonicalisation,
  both metadata documents parsed by the SDK's zod schemas, token formats.
- Vitest (DB integration, opt-in like the other DB files): code exchange, double use, rotation, family revoke on reuse,
  expiry on read, cap per user, connection reuse on re-consent.
- Playwright (`e2e/mcp-oauth.spec.ts`): anonymous `POST /api/mcp` → 401 header → PRM → AS metadata; DCR; signed-in
  SALES user (role set in the DB as in `admin-access.spec.ts`) consents; token exchange; `initialize` + `tools/list`
  with the token; refresh; revoked connection → 401. A `USER` gets `access_denied`; user B can't redeem user A's code;
  user B's token can't read A's drafts (`not_found`).
- Manual, on prod after merge: Inspector, claude.ai web and Desktop, Claude Code (loopback), ChatGPT (phase 2).

## Cost and scale-to-zero

No timers or polling. Discovery documents read nothing and are CDN-cached. A token check reads Neon once per MCP call,
which only happens while a person is using a connector, the same as API keys today. Cleanup rides the existing daily
retention cron.

## Size

Phase 1 about 1,200–1,500 lines with tests (most of it the token and code store and its tests); phase 2 about 300.

## Decided (2026-12-06)

1. Only SALES+ connect; sellers connecting their own assistant is a later decision.
2. Consent every time; no remembered clients.
3. Redirect allowlist on (`MCP_OAUTH_REDIRECT_HOSTS`, default `claude.ai,chatgpt.com`, plus loopback).
4. Access 1 h, refresh 30 days sliding, rotated.

## Built differently from the plan

- `/oauth/authorize` is not in `SIGNED_IN_SECTIONS`: middleware's sign-in redirect sends an absolute
  `callbackUrl`, which `safeCallbackPath` refuses, so the request would be lost. The page checks the session
  itself and passes a relative `callbackUrl`; `safeCallbackPath` now allows 2048 characters and encoded
  slashes in the query (still refused in the path).
- Codes carry an `awzg_` prefix.
- `/oauth/authorize` stays public even though middleware's sign-in redirect now keeps a relative
  `callbackUrl` (#302): the page checks the request before the session, so an invalid one gets its error
  page signed in or not.
- CIMD (phase 2, checked against draft -03 on 2026-12-08): public clients only. ChatGPT's document prefers
  `private_key_jwt` but lists `none`, and the draft has the AS pick from the overlap, so we verify no JWTs; a
  token request carrying a client assertion is `invalid_client`. The document is fetched at authorize only (not
  the token path), cached on the `OAuthClient` row until `metadataExpiresAt` (Cache-Control max-age clamped to
  5 min–24 h, 1 h default), 5 KB cap (the draft's figure, not 10 KB). `logo_uri` is not stored: the draft
  requires a shown logo to be re-hosted, and the consent screen shows none; it names the host that published
  the document instead. Claude Code's document (`https://claude.ai/oauth/claude-code-client-metadata`) has
  port-less loopback redirects, which match any port. Whether claude.ai connectors use CIMD is not published.
