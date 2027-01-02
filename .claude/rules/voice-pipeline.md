---
description: Current voice pipeline (STT cascade, parse-order, voice drop and menu builders), moved from CLAUDE.md
paths: ["lib/anthropic.ts","lib/sarvam.ts","lib/stt-source.ts","lib/parse-*.ts","lib/voice-command*.ts","components/voice/**","lib/hands-free*.ts","lib/buyer-voice.ts","components/storefront/StoreVoice.tsx","components/storefront/VoiceOrderDialog.tsx","components/drops/orders/HandsFreeDialog.tsx","lib/circuit-breaker.ts","lib/ai-usage-guard.ts","app/api/ai/**","hooks/useVoice*.ts","components/ai/**","components/pos/**","tests/golden/**","workers/voiceLog.worker.ts"]
---

<!-- Generated from .cursor/rules/voice-pipeline.mdc by scripts/sync-agent-rules.mjs. Edit the source, then re-run. -->

# Current voice pipeline (STT cascade

Moved out of CLAUDE.md so it loads only when matching files are in play. CLAUDE.md keeps the cross-cutting rules.

## Voice pipeline: STT and NLU are deliberately separate (see ARCHITECTURE.md §3 ADR)

```
mic → STT (ASR only, no LLM) → transcript → /api/ai/parse-order (Claude) → cart
```

- **Never send audio to Anthropic. Never use Claude for transcription.** Only `transcript` + `menu`
  enter the LLM prompt.
- `POST /api/ai/transcribe` runs a per-language provider cascade, each hop guarded by its own
  circuit breaker (`lib/circuit-breaker.ts`, Upstash-backed) and minute quota (`lib/ai-usage-guard.ts`):
  - `te/kn/ta` → Sarvam → Groq → Whisper
  - `en/hi` → OpenAI → Groq → Whisper
  - OpenAI, Groq and Whisper are skipped when not configured (Sarvam is always tried for
    `te/kn/ta`). Whisper only joins when `WHISPER_STT_URL` is set **and** `WHISPER_STT_SECRET` is
    at least 16 characters — a shorter secret silently drops it. Sarvam defaults to `saaras:v3`.
  - Browsers label recordings `audio/webm;codecs=opus`; Sarvam answers 400 to any MIME parameter, so
    `lib/sarvam.ts` sends the bare type (`withPlainAudioType`). Live check: `npx tsx scripts/sarvam-mime-check.ts`.
    Each failed attempt in the log line carries a `code` (`http_400`, `timeout`), never the provider's text.
  - The route is plan-gated (`requirePlan(..., Plan.STARTER)`) for every language.
  - **Kannada is offered; `te/ta` are dormant.** The picker (`VOICE_LANGUAGES` in `lib/constants.ts`)
    offers `en-IN`, `hi-IN` and `kn-IN`. Kannada has no Web Speech route: all three voice features record
    audio and call this route, so it needs a network, `SARVAM_API_KEY`, and Starter or the trial (a Lite
    or grandfathered FREE store gets the 402 and the tap fallback). Sarvam is asked for romanised text
    (`mode=translit`, saaras:v3 only); the Groq / Whisper fallbacks return Kannada script, so all three
    parse prompts read both. Telugu and Tamil keep the same code path and golden fixtures, reachable
    only through legacy `VendorSettings.voiceLang` rows or a direct `PATCH /api/vendor` (which still
    accepts `SUPPORTED_VOICE_LANGS`).
  - Cascade exhaustion returns **200** with `{ error: "all_providers_failed", fallback: "quickadd" }`
    — the client falls back to tap input, it is not an error state for the vendor.
  - `en/hi` normally never reach this route at all: the browser does Web Speech locally, unless
    `NEXT_PUBLIC_VOICE_FALLBACK_ENABLED=true` routes them through the server cascade.
  - Provider ids are one list, `STT_SOURCES` in `lib/stt-source.ts`.
- `POST /api/ai/parse-order` runs two-tier Claude with forced `add_items` tool-use
  (`lib/anthropic.ts`). Haiku 4.5 primary → escalates to Sonnet 4.5 per `shouldEscalate()`
  (empty cart on a >3-word transcript, empty cart with no unmatched, or low confidence + unmatched)
  and on any Haiku throw. The menu JSON block carries `cache_control: ephemeral` and is emitted by
  `stableMenuJson()` — **key ordering and sort order are load-bearing for the prompt cache; don't
  reorder them casually.**
- Model output is not trusted directly: `alignParsedItemsToMenu()` re-anchors ids/prices to real
  menu rows and `rescueMatchFromTranscript()` (`lib/parse-order-align.ts`) does a last-ditch
  string match when the model returns nothing.
- Telemetry is fire-and-forget: enqueue `voice-parse-log` on BullMQ, never await, swallow enqueue
  failures. The cashier never waits on logging.

**Voice drop builder** — `POST /api/ai/parse-drop` (`lib/parse-drop.ts`, MANAGER) turns a cook's
spoken plan ("aaj ke liye 20 ragi laddu 150 rupaye, pickup shaam 6 se 8, order 4 baje tak") into a
**draft** `DropDraft` (`lib/parse-drop-types.ts`, client-safe) for the drop form; it saves nothing.
Same shape as parse-order: forced `build_drop` tool, Haiku → Sonnet (`shouldEscalateDrop()`: Haiku
throws, empty items on a >3-word transcript, or ≥ half the items without a valid menu id), menu block
from `stableMenuJson()` with `cache_control`, and today's IST date/time only in the uncached
transcript block. `postProcessDropDraft()` never trusts the model: relative days resolve from server
time in IST, times are re-validated, items re-anchor to this vendor's menu (unknown ids → name match
via `rescueMatchFromTranscript()`, else `unmatched`), rupees go through `rupeesToPaise`, counts clamp,
and anything `dropUpsertSchema` would reject becomes a `warnings` entry, not an error. Missing
`ANTHROPIC_API_KEY` → 503 `{ error: "voice_unavailable", fallback: "form" }`. No `voice-parse-log`
(the log has no kind column). Golden set `tests/golden/parse-drop/`:
`npm run test:golden:drop:validate` offline, `GOLDEN_PARSE_DROP_LIVE=1 npm run test:golden:drop` live.

**Voice menu builder** — `POST /api/ai/parse-menu` (`lib/parse-menu.ts`, CASHIER) turns a spoken dish
list ("masala chai 15, samosa 20, vada pav 25 — snacks mein; mango lassi 60, drinks") into a **draft**
`MenuDraft` (`lib/parse-menu-types.ts`, client-safe); it saves nothing. Forced `add_menu_items` tool,
Haiku → Sonnet (`shouldEscalateMenu()`: Haiku throws, empty items on a >3-word transcript, or most
dishes priceless although the transcript has numbers); cached block = `stableMenuJson()` of the
vendor's WHOLE menu (unavailable items too) + its sorted category list. `postProcessMenuDraft()`
never trusts the model: existing items match by exact name/alias, then a model id only if it is this
vendor's and ≥ 0.6 similar, then server fuzzy ≥ 0.85 with a clear winner (else a new dish);
`rupeesToPaise`, prices ≤ 0 or > ₹1,00,000 dropped (`priceSpoken: false`, new rows carry 0 — the UI
must ask), repeats merged (last price wins), 50-row cap, categories snapped to existing spellings.
The UI saves confirmed rows with `POST /api/menu/bulk` (one `$transaction`: price-only updates with
compound `where { id, vendorId }`, foreign ids → `skipped`; creates via `lib/menu-create.ts`, the same
slug/alias/sortOrder path as `POST /api/menu`). Golden set `tests/golden/parse-menu/`:
`npm run test:golden:menu:validate` offline, `GOLDEN_PARSE_MENU_LIVE=1 npm run test:golden:menu` live.

**Voice commands** — the floating "Ask by voice" button in the vendor layout
(`components/voice/`, hidden on `/pos` and the pre-order form, which have their own mic; the sheet loads on the
first tap) → `POST /api/ai/command` (CASHIER). It answers a question about the store, names a screen to open, or **proposes** a
change, and **writes nothing** itself. Changes (`lib/voice-action.ts`, read its header): one order a step forward (accept,
ready, out for delivery, handed over, paid) or one item (sold out, back on sale, stock set / add / remove). The server finds
the order (end of the bill number; numbers restart daily, so several can match) or the item, and the seller's tap on "Yes, …"
calls the screen's own route, which checks everything again. Never a spoken yes, never cancel / refund / undo (those get
"not by voice yet" and a link). **Everyday entry** (`lib/voice-entry.ts`, read its header; reads in `lib/voice-entry-server.ts`), MANAGER and up,
checked before any read: an expense, stock bought, a new price, a percentage sale on everything or one item, an offer switched on / off.
"Bought" follows `vendorCostMethod`: a received purchase under ITEM_COST, an ingredients expense under SPEND (both offered when a kitchen names
an item it sells). `guardPriceTalk` holds whatever the model says: a price never becomes a stock count, "5 more" never becomes a price, a sale
"today" ends tonight. `matchKnownPhrase()`
(`lib/voice-command.ts`) answers whole known phrases with no model call; the rest goes to Claude
(`lib/voice-command-parse.ts`, forced `run_command`, Haiku → Sonnet only on a throw), which only picks a command from
the list and repeats the number, item and quantity it heard. Figures come from the loaders their own screens use (`lib/voice-command-server.ts`) and the sentences are
fixed copy in en / hi / kn, so the model never writes a number. PII: `scrubTranscript()` removes phone numbers, UPI ids
and the names of buyers on the board before the Claude call (best effort: not across scripts), and the log line
`voice_command` never has the transcript. Billing: phrases and tapped questions (`{ ask }`, the tap fallback) work in a
locked store; only the Claude step needs `requireActiveBilling`. Answers are spoken by on-device voices only
(`lib/voice-reply.ts`). Golden set: `GOLDEN_VOICE_COMMAND_LIVE=1 npm run test:golden:command`.

**Hands-free mode** (`lib/hands-free.ts`, read its header; `components/drops/orders/HandsFreeDialog.tsx`, lazy): a button on
the board's To make / To pack tab reads those orders aloud, soonest first, and moves on spoken words (next, back, repeat, ready,
yes, no, undo, total, stop, "order 42"). A view over the board's rows and `runAction`, not a second board. Words are matched on
the device against a fixed list, whole phrases only: no model, no route, no transcript, works on every plan and in a locked store.
**The only spoken "yes" in the app** is for `mark_ready`, on the order on screen, within 20 s of the question, because Undo
(`unready`) takes it back. Don't add a word that accepts, takes money, hands over, dispatches or cancels. `lib/hands-free-listener.ts`
keeps Web Speech on (restart after each end, off while it speaks or the page is hidden, off after 20 min without a known word). It listens
in hi-IN for a Hindi store and en-IN for every other: Kannada sellers say the English words and hear Kannada. Never read out a buyer's name.

**Order by voice, for buyers** (`lib/buyer-voice.ts`, read its header; `StoreVoice.tsx`, `VoiceOrderDialog.tsx` in
`components/storefront/`): a mic in the store page's sticky bar. The buyer says items and quantities in English or Hindi, checks
the list, and a tap adds them to the cart; checkout is never reached by voice. Everything is matched in the buyer's browser on
the names the page shows: no route, no model, no transcript sent, so anonymous visitors can't spend AI money and every plan has it.
`foldWord()` gives Devanagari and English letters one rough spelling. A word that fits several items comes back with all of
them and the buyer picks; words that fit nothing are shown, never dropped. Each list that owns a cart registers with
`useStoreVoiceList` and keeps its own limits. No mic when nothing takes orders or in an in-app browser (Instagram, WhatsApp).
