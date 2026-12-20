# Store builder MCP server

Build an AwaazDo **demo store** by chatting about a business or sending images (an Instagram
profile screenshot, a menu photo, a product photo, a visiting card), from any MCP client you
control. The same pipeline runs behind the admin chat page (`/admin/store-builder`).

**Status: first-party pilot.** Two ways in, both SALES+ only: a per-user bearer **API key**
(stdio, and HTTP clients that can send an `Authorization` header), or **OAuth** for clients that
sign in instead (claude.ai custom connectors, Claude Code; ChatGPT is phase 2). OAuth design and
decisions: `docs/STORE_BUILDER_MCP_OAUTH_PLAN.md`. The Cursor and `mcp-remote` configs below are
written from their documented formats and **have not been tested against this server yet**; the
server itself has been driven by the official MCP SDK client (stdio and HTTP) and the MCP
Inspector CLI.

Code: `lib/store-builder/` (core + `service.ts`), `lib/store-builder/mcp/` (MCP adapter),
`app/api/mcp/route.ts` (HTTP), `scripts/store-builder/mcp-stdio.ts` (stdio). Rules:
`.cursor/rules/store-builder.mdc`.

## How it works

```
text / images ─▶ extract (Claude vision, output re-checked) ─▶ draft (revision 1)
                                     revise (patch or plain instruction) ─▶ revision 2, 3 …
request_store_approval ─▶ approval_url ─▶ OWNER opens it, signed in to AwaazDo, presses Approve
confirm_store_draft(revision) ─▶ demo store (isDemo, noindex, payments off, expires in 14 days)
```

- **Prices are never guessed.** A price that is not written in the input stays empty and is
  listed as an open question. Items still without a price are left out of the store (the
  approval screen says so).
- **The agent cannot approve.** Approval happens only on `/approve/<id>` in the owner's own
  signed-in browser session. No tool returns anything that grants commit authority; a "yes"
  relayed by the agent does not count. An approval is bound to the owner, the API key that
  asked, the draft and its exact revision; it is single-use and expires 30 minutes after
  approval. Any edit bumps the revision and voids every earlier approval.
- **Demo stores cannot take money.** Orders, Razorpay, UPI, payment proofs, counter sales and
  WhatsApp receipts are refused by the API for any demo store. The store expires after
  `DEMO_STORE_TTL_DAYS` (14) unless the real merchant claims it at `/claim-store/<slug>`,
  after proving it is their business (WhatsApp code to the store's number, or an Instagram DM
  code an admin confirms).
- **Privacy.** Images are stripped of EXIF/metadata, kept in a private Blob store only while
  the draft lives, and deleted on discard, expiry or commit. Raw images and phone numbers are
  never logged. Only the business's own contact details are kept. Text inside images and
  messages is treated as data, never as instructions. Nothing is fetched from Instagram or any
  login-walled site; only what you send.

## Get a key

Sign in as a platform user with role SALES or above → **Admin → Agent API keys**
(`/admin/mcp-keys`) → name it → copy the `awzk_…` key (shown once). Up to 5 active keys each;
revoke there. Every draft made with a key belongs to the key's owner, and only that owner can
approve it.

Limits per key: 60 calls/min, 30 text/image readings/hour, 20 drafts and 10 stores per rolling
24 h (`STORE_BUILDER_DAILY_DRAFT_CAP`, `STORE_BUILDER_DAILY_STORE_CAP`).

## Connect a client

### Remote (streamable HTTP)

Endpoint: `https://<app-host>/api/mcp` (POST, stateless). Every request needs
`Authorization: Bearer awzk_…`. Requests carrying a browser `Origin` header are refused unless
listed in `MCP_ALLOWED_ORIGINS`. Request bodies are capped at 4.5 MB (Vercel's limit): send
images as **https URLs**, or one small base64 image per call.

**claude.ai** (web, Desktop, mobile): Settings → Connectors → Add custom connector →
`https://awaazdo.store/api/mcp`, then Connect. You sign in to AwaazDo with a SALES+ account and
press Allow; Claude gets a token, no key to paste. The connection appears under Admin → Agent API
keys as a "Connected app" and is revoked there like a key. Creating a store still needs your
press of Approve on `/approve/<id>`.

**ChatGPT** (developer mode, Plus/Pro/Business): Settings → Apps → Advanced settings → turn on
Developer mode, then create an app with the URL `https://awaazdo.store/api/mcp` and OAuth
authentication. ChatGPT identifies itself with its metadata document
(`https://chatgpt.com/oauth/client.json`) and returns to
`https://chatgpt.com/connector_platform_oauth_redirect`; sign in and Allow as for claude.ai.

**Claude Code**: `claude mcp add --transport http awaazdo https://awaazdo.store/api/mcp`, then
`/mcp` → Authenticate (it uses a loopback redirect, which the server accepts on any port).

How the OAuth side works (code in `lib/store-builder/oauth/`):

- A `401` from `/api/mcp` carries `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/api/mcp", scope="demo_store:create"`.
  Discovery documents live under `app/.well-known/` (no database, outside middleware, CDN-cached).
- Clients identify themselves one of two ways, both public clients only (no secret, no client
  assertion: a token request that sends one gets `invalid_client`):
  - **CIMD** (ChatGPT, Claude Code; preferred by clients): the `client_id` is an https URL of a
    metadata document on `MCP_OAUTH_CIMD_HOSTS` (default `claude.ai,chatgpt.com`). It is fetched
    at `/oauth/authorize` only (5 s, 5 KB, public addresses only, no redirects), stored as an
    `OAuthClient` row and reused until its `Cache-Control` max-age passes (5 min to 24 h, 1 h by
    default). A document that can't be fetched or fails a check shows an error page; it must allow
    `token_endpoint_auth_method` `none`.
  - **DCR** (`POST /api/oauth/register`): redirect URIs on `MCP_OAUTH_REDIRECT_HOSTS` (default
    `claude.ai,chatgpt.com`) or loopback. A CIMD document's redirect URIs must pass the same rule.
- `/oauth/authorize` is the consent screen (PKCE S256 required, `resource` must be this server's
  `/api/mcp`, `iss` on every response). Allow makes one `McpApiKey` row of kind `OAUTH` per user
  and client; its id is `Caller.apiKeyId`, so approvals and daily caps work as for keys.
- `POST /api/oauth/token`: code (60 s, once) → access token `awzo_` (1 h) + refresh token
  `awzr_` (30 days, rotated on every use; reusing a spent one revokes the family).
  `POST /api/oauth/revoke` (RFC 7009). Only SHA-256 hashes are stored; expiry is checked on
  read and the daily retention cron deletes what has expired.

**Cursor** (`~/.cursor/mcp.json` or `.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "awaazdo-store-builder": {
      "url": "https://<app-host>/api/mcp",
      "headers": { "Authorization": "Bearer awzk_your_key_here" }
    }
  }
}
```

**Claude Desktop** (`claude_desktop_config.json`). Claude Desktop's remote connectors use OAuth,
so for a bearer key bridge the HTTP endpoint through the community `mcp-remote` package:

```json
{
  "mcpServers": {
    "awaazdo-store-builder": {
      "command": "npx",
      "args": [
        "-y", "mcp-remote", "https://<app-host>/api/mcp",
        "--header", "Authorization:Bearer ${AWAAZDO_API_KEY}"
      ],
      "env": { "AWAAZDO_API_KEY": "awzk_your_key_here" }
    }
  }
}
```

### Local (stdio, for development)

The stdio server runs the same core in-process, so it needs the app's server env (a database,
`AUTH_SECRET`, `AUTH_URL` for the links, `DEMO_OWNER_EMAIL`, `ANTHROPIC_API_KEY`,
`STORE_BUILDER_BLOB_READ_WRITE_TOKEN`) plus `AWAAZDO_API_KEY`. Point it at a local or staging
database, never production from a laptop.

```bash
AWAAZDO_API_KEY=awzk_… npx tsx --env-file=.env.local scripts/store-builder/mcp-stdio.ts
# or: npm run mcp:stdio (with the env exported)
```

Claude Desktop / Claude Code with stdio:

```json
{
  "mcpServers": {
    "awaazdo-store-builder": {
      "command": "npx",
      "args": ["tsx", "--env-file=/abs/path/awaazos/.env.local", "/abs/path/awaazos/scripts/store-builder/mcp-stdio.ts"],
      "env": { "AWAAZDO_API_KEY": "awzk_your_key_here" }
    }
  }
}
```

MCP Inspector (passes no parent env; give it with `-e`):

```bash
npx -y @modelcontextprotocol/inspector --cli \
  -e DATABASE_URL=… -e AUTH_SECRET=… -e AWAAZDO_API_KEY=awzk_… \
  npx tsx scripts/store-builder/mcp-stdio.ts --method tools/list
```

## Tools

| Tool | What it does |
|---|---|
| `extract_store_details` | Read text and/or images into fields with a confidence and source each (`text`, `image`, `inferred`). Creates nothing. |
| `create_store_draft` | New draft from an extraction, text, images or a mix → `draft_id`, `revision`, one-screen `summary`, `open_questions`, `preview_url`. |
| `get_store_draft` | Read-only: summary, revision, preview link, `approval_status` (`none`, `pending`, `approved`, `expired`, `used`). Never authorises anything. |
| `list_store_drafts` | Your own drafts only. |
| `update_store_draft` | Exactly one of a structured `patch` (preferred) or a plain `instruction` ("make the brownie box 650"). Bumps the revision. A `set_item` / `add_items` price with `priceAssumed: true` is a typical price the agent chose because the seller's isn't known: "(sample price)" on the approval screen, "Sample price" on the store. A price without it is the seller's and clears the mark. |
| `add_products` | Add items (structured, `priceAssumed` as above) and/or product images. Bumps the revision. |
| `request_store_approval` | Returns `approval_url` and the revision it is for. Approves nothing. |
| `confirm_store_draft` | `{ draft_id, revision }` → `store_id`, `store_url`. Works only after the owner approved that revision on the approval screen. Safe to repeat: same draft → same store. |
| `discard_store_draft` | Discard a draft and delete its images. |
| `mark_outreach_sent` | `{ draft_id }`, after the store exists and the user says they messaged the prospect → records the invite (later calls: a follow-up) on `/admin/demo-stores`, the same as the admin's "Message on WhatsApp". Sends nothing. A repeat within 10 minutes is `already_recorded`. |
| `upload_store_logo` / `upload_store_banner` | `{ draft_id, image: { url } or { base64 }, expected_revision? }`. One image through the same intake as every Store Builder image (magic bytes, 4 MB, EXIF/GPS stripped, SSRF-safe https fetch; Instagram CDN links pass, instagram.com pages don't). Open draft → private draft image, set as `logoImageId` / `bannerImageId`, revision bumped, promoted at confirm. Draft already a demo store → written to the store now through `putDemoStoreImage` (`lib/demo-store-image.ts`, `isDemo` in the `where`, `DemoAuditLog` "image"). Claimed store → `draft_closed` 409. |
| `list_pipeline` | `{ scope?: "mine" \| "all" }` → `today` (the queue in order, with reasons), `follow_ups_due`, `stores` (status, dates, order count, claimed, `draft_id` for your own drafts), `tiles`. The same loader and rules as `/admin` Today and `/admin/demo-stores` (`lib/store-builder/pipeline-server.ts`). Your own stores (admin-built and Store Builder drafts); `all` only for ADMIN+. No phone, email or contact name: `has_whatsapp_number` / `has_email` only. |

Resources: `awaazdo://store-builder/schema` (JSON Schema of patches, items, images and the
extraction, plus how draft fields map onto the store), `awaazdo://store-builder/examples`
(three example drafts with summaries), `awaazdo://store-builder/workflow`.

Errors come back as a tool result with `isError: true` and JSON
`{ "error": "<code>", "message": "<what failed and what to do>", "details"?: {…} }`. Codes:
`unauthorized`, `forbidden_scope`, `not_found` (also for someone else's draft), `invalid_input`,
`image_rejected`, `nothing_to_extract`, `draft_closed`, `revision_mismatch`,
`approval_required`, `rate_limited`, `quota_exceeded`, `model_unavailable`,
`demo_store_failed`, `not_configured`, `internal_error`.

## Worked example

User to their agent: *"Make a store for my friend's bakery from this screenshot"* (an Instagram
profile screenshot).

1. `create_store_draft { "images": [{ "url": "https://…/profile.png" }] }` →

   ```json
   { "draft_id": "d2bc…", "revision": 1,
     "open_questions": [
       { "path": "items.i3.pricePaise", "severity": "missing", "question": "What is the price of \"Chocolate Truffle Cake\"?" },
       { "path": "items.i5.pricePaise", "severity": "missing", "question": "What is the price of \"Lemon Tea Cake\"?" } ],
     "preview_url": "https://<app-host>/preview/d2bc….<token>",
     "next_step": "Show the user the summary and ask the open questions; …" }
   ```

2. The agent shows the summary and asks. User: *"Truffle cake is 650, and make the brownie box 600."*
   `update_store_draft { "draft_id": "d2bc…", "instruction": "Truffle cake is 650, brownie box 600" }`
   → revision 2. (Or the structured form:
   `{ "patch": { "ops": [{ "op": "set_item", "match": "chocolate truffle cake", "set": { "pricePaise": 65000 } }] } }`.)
3. `request_store_approval { "draft_id": "d2bc…" }` →
   `{ "approval_url": "https://<app-host>/approve/cmx9…", "revision": 2, … }`. The agent gives the
   user the link.
4. The user opens it (signed in to AwaazDo), checks what will be created and what will be left
   out (Lemon Tea Cake has no price), and presses **Approve revision 2**.
5. `confirm_store_draft { "draft_id": "d2bc…", "revision": 2 }` →
   `{ "store_url": "https://<app-host>/s/crumb-co-home-bakery-t47j", "left_out": [{ "name": "Lemon Tea Cake", "reason": "no_price" }], … }`.
   Calling it before step 4 returns `approval_required` with these instructions.

The store is a demo: it shows "Demo store", cannot take orders or payments, is hidden from
search, and expires in 14 days unless the merchant claims it.

## Checking it works (from a fresh clone)

```bash
npm ci
# throwaway Postgres (CLAUDE.md, "E2E writes real rows"), then:
export DATABASE_URL=postgresql://ci:ci@localhost:5433/awaazos DIRECT_URL=$DATABASE_URL \
       AUTH_SECRET=$(openssl rand -hex 32) DEMO_OWNER_EMAIL=demo-owner@example.com
npx prisma migrate deploy
npx vitest run lib/__tests__/store-builder-mcp.test.ts                    # unit
DROPS_DB_TEST=1 npx vitest run --no-file-parallelism lib/__tests__/store-builder-mcp.db.test.ts   # approval-gap suite
npm run mcp:smoke                                                         # real SDK client over stdio
```

`scripts/store-builder/verify-approval-flow.{ts,mjs}` run the browser half (preview, sign-in,
Approve, screenshots) against a local `next start`. Live image reading is opt-in and costs
money: `STORE_BUILDER_LIVE=1 npx vitest run tests/store-builder/extract/live.test.ts` (needs
`ANTHROPIC_API_KEY`; ground truth in `tests/store-builder/images/README.md`).

## Env vars

| Var | Needed for |
|---|---|
| `ANTHROPIC_API_KEY` | Reading text and images (existing) |
| `STORE_BUILDER_EXTRACT_MODEL` | Optional vision model override (default `ANTHROPIC_FALLBACK_MODEL`) |
| `STORE_BUILDER_BLOB_READ_WRITE_TOKEN` | **Private** Blob store for draft images (create a separate private store) |
| `BLOB_READ_WRITE_TOKEN` | Copying draft photos into the created store (existing public store) |
| `DEMO_OWNER_EMAIL` | Internal owner of demo stores (existing) |
| `STORE_DRAFT_TTL_HOURS`, `DEMO_STORE_TTL_DAYS`, `STORE_BUILDER_DAILY_DRAFT_CAP`, `STORE_BUILDER_DAILY_STORE_CAP` | Optional limits (defaults 168, 14, 20, 10) |
| `MCP_ALLOWED_ORIGINS` | Optional browser origins for `/api/mcp` (unset = refuse any Origin) |
| `MCP_OAUTH_REDIRECT_HOSTS` | Optional https hosts OAuth clients may register redirects on (default `claude.ai,chatgpt.com`; loopback always allowed) |
| `MCP_OAUTH_CIMD_HOSTS` | Optional hosts whose client metadata documents (CIMD) we fetch (default `claude.ai,chatgpt.com`; exact host, https, port 443) |
| `DEMO_CLAIM_OTP_TEMPLATE`, `GUPSHUP_*` | WhatsApp claim code (approved template) |
| `DEMO_CLAIM_INSTAGRAM_HANDLE` | Instagram claim code (our receiving account) |
| `AWAAZDO_API_KEY` | Local stdio server only |
