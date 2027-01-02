# scripts/

Operational utilities. Not deployed; run locally only, except `check-migrations.mjs`, which is part
of `npm run build`.

| Script | npm script | What it checks |
|---|---|---|
| `sarvam-roundtrip.mjs` | `npm run smoke:sarvam` | Sarvam TTS → STT round trip (no audio file needed) |
| `openai-stt-smoke.mjs` | `npm run smoke:openai` | OpenAI transcription of a local clip |
| `groq-stt-smoke.mjs` | `npm run smoke:groq` | Groq Whisper transcription of a local clip |
| `whisper-stt-smoke.mjs` | `npm run smoke:whisper` | Self-hosted Whisper (`services/whisper-stt`) on a local clip |
| `generate-pwa-icons.mjs` | none | Regenerates the PWA / push icons in `public/` |
| `sync-agent-rules.mjs` | `npm run sync:agent-rules` | Regenerates `.claude/rules` + `.claude/skills` from `.cursor/` |
| `check-migrations.mjs` | `npm run db:check` (and inside `npm run build`) | Fails when the database has not had every migration in `prisma/migrations` applied |
| `check-bundle-budget.mjs` | `npm run perf:budget` | First-load JS per route from the last `npm run build`, against `perf-budget.json`. Runs in CI. See `docs/PERFORMANCE.md` |
| `perf-lighthouse.mjs` | `npm run perf:lighthouse` | Mobile Lighthouse (median of 3) against a locally running production build. Manual only. See `docs/PERFORMANCE.md` |
| `seed-quiche-plans.ts` | `npm run seed:quiche-plans -- <slug>` | Dry-runs (or with `--create`, writes) five tagged quiche flavours, a Bhel Puri and the Weekly / Family Weekly offers for one test store. Local databases only unless `--allow-remote` |
| `razorpay-create-plans.ts` | `npm run razorpay:create-plans` | Dry-runs (or with `-- --create`, creates) the Starter monthly/yearly subscription plans in Razorpay; prints the env ids |
| `partner/screenshot-partner-terms.mjs` | none | Seeds a partner (local DB only) and screenshots `/partner-terms`, the accept step on `/partner`, and `/partner/statement` (phone, desktop, PDF) against a local `next start` built with `PARTNER_TERMS_ACCEPTING=1` |
| `partner/screenshot-partner-ending.mjs` | none | Seeds a SUPER_ADMIN and a partner (local DB only), ends the partnership through the admin form and screenshots the form, the ended card, `/partner` and `/partner/statement` |
| `partner/render-final-statement-email.ts` | none | Renders the final statement email to HTML and text with sample figures (`npx tsx …  <out-dir> [conduct]`); sends nothing |
| `partner/screenshot-partner-welcome.mjs` | none | Seeds a SUPER_ADMIN and a partner with an email (local DB only) and screenshots the login section, the confirm dialog and the result of "Email a sign-in link" |
| `partner/render-partner-welcome-email.ts` | none | Renders the partner welcome email to HTML and text with sample values (`npx tsx … <out-dir> [replacement]`); sends nothing |
| `partner/screenshot-partner-payout-details.mjs` | none | Seeds a SUPER_ADMIN and a partner with a login (local DB only; the app needs `PARTNER_DETAILS_ENCRYPTION_KEY`) and screenshots the partner entering payout details, then the admin card's masks, the payout form and a recorded reveal |
| `partner/render-partner-payout-details-email.ts` | none | Renders the "your payout details changed" email to HTML and text with sample masked values (`npx tsx … <out-dir>`); sends nothing |

The smoke scripts are one-shot round trips against a live provider, for checking credentials and
connectivity. They read keys from `.env.local` (an already-set environment variable wins) and never
print a key in full. Use your own or synthetic clips only, never vendor or customer audio. Pass
arguments to an npm script after `--`, e.g. `npm run smoke:openai -- clip.webm en-IN`.

## `sarvam-roundtrip.mjs`

Synthesises a phrase with Sarvam TTS (`bulbul:v2`, speaker `anushka`), sends the WAV back through
Sarvam STT (`SARVAM_STT_MODEL`, default `saaras:v3`), and checks that the transcript overlaps the
input by word-level Jaccard similarity.

```bash
# default: "दो समोसा और एक चाय दे दो" in hi-IN
npm run smoke:sarvam

# or custom phrase + lang
node scripts/sarvam-roundtrip.mjs "ek aloo samosa de do" hi-IN
node scripts/sarvam-roundtrip.mjs "ఒక చాయ్ ఇవ్వండి" te-IN
```

Env: `SARVAM_API_KEY`, optional `SARVAM_STT_MODEL`. Exit codes:

- `0`: TTS and STT both succeeded and Jaccard >= 0.4
- `1`: network / HTTP / parse / config error (see the emitted JSON)
- `2`: both APIs returned 200 but the transcript barely overlaps the input (model degradation;
  worth investigating before a vendor demo)

## `openai-stt-smoke.mjs`

```bash
node scripts/openai-stt-smoke.mjs <path-to-audio> [lang]
```

`lang` is `en-IN` or `hi-IN` (default `hi-IN`). Model is `OPENAI_STT_MODEL`, default
`gpt-4o-mini-transcribe`. Env: `OPENAI_API_KEY`. Files over 25 MB are rejected. Exit `0` on a
transcript, `1` on any failure. Don't send real customer audio to an org without zero data
retention.

## `groq-stt-smoke.mjs`

```bash
node scripts/groq-stt-smoke.mjs <path-to-audio> [lang]
```

`lang` is one of `en-IN`, `hi-IN`, `te-IN`, `kn-IN`, `ta-IN` (default `hi-IN`). Model is
`GROQ_STT_MODEL`, default `whisper-large-v3-turbo`. Env: `GROQ_API_KEY`. Exit `0` on a transcript,
`1` on any failure. Don't run it on vendor audio until a DPDP-compliant agreement with Groq is in
place.

## `whisper-stt-smoke.mjs`

```bash
node scripts/whisper-stt-smoke.mjs <path-to-audio> [lang]
```

Posts the clip to `${WHISPER_STT_URL}/v1/transcribe` with `Authorization: Bearer
${WHISPER_STT_SECRET}`. `lang` is one of `en-IN`, `hi-IN`, `te-IN`, `kn-IN`, `ta-IN` (default
`hi-IN`). `WHISPER_STT_SECRET` must be at least 16 characters. Exit `0` on a transcript, `1` on any
failure. The Fly app scales to zero, so the first call after idle is slow.

## `generate-pwa-icons.mjs`

```bash
node scripts/generate-pwa-icons.mjs
```

Renders `icon-192.png`, `icon-512.png`, `apple-touch-icon.png` and `badge-72.png` into `public/`
from an inline SVG, using the Playwright Chromium already installed for e2e.

## `sync-agent-rules.mjs`

```bash
npm run sync:agent-rules                     # write .claude/
node scripts/sync-agent-rules.mjs --check    # exit 1 if .claude/ is out of date
```

`.cursor/rules/*.mdc` and `.cursor/skills/` are the source of truth for agent conventions. This
converts each rule to Claude Code's format (`.md`, `globs` → `paths`, `alwaysApply: true` → no
`paths`), copies skills verbatim, and deletes anything in `.claude/rules` or `.claude/skills` that
has no source. A rule with neither `alwaysApply` nor `globs` is an error, since Claude Code has no
manual-only equivalent.

## `check-migrations.mjs`

```bash
npm run db:check                          # check the database in .env now
node scripts/check-migrations.mjs         # what the build runs: a no-op unless VERCEL_ENV=production
```

The deploy gate for skipped migrations. It reads `_prisma_migrations` once and exits `1` when a folder
in `prisma/migrations` is not applied, when a migration failed and was not resolved, or when it can't
read the table. Migrations the database has and this commit doesn't are allowed, because
`prisma migrate deploy` runs before the merge and other branches deploy in between. It prints
migration names only, never the connection string. `SKIP_MIGRATION_CHECK=1` on the Vercel project
skips it (emergency only). Don't move it to a timer or a health check: once per deploy lets Neon sleep.
