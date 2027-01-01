import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { reserveAnthropicTokens } from "@/lib/ai-usage-guard";
import { requireEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { getAiLimiterForPlan, tooManyRequests } from "@/lib/ratelimit";
import { AuthError, requireActiveBilling, requireVendorRole } from "@/lib/rbac";
import { storeKind } from "@/lib/store-vocabulary";
import type { VoiceActionAnswer } from "@/lib/voice-action";
import {
  actionReply,
  factsReply,
  isActionCommand,
  isEntryCommand,
  isPlainCommand,
  matchKnownPhrase,
  plainReply,
  replyLang,
  VOICE_QUESTIONS,
  type VoiceCommand,
  type VoiceCommandReply,
} from "@/lib/voice-command";
import { parseVoiceCommand, scrubTranscript } from "@/lib/voice-command-parse";
import { loadBuyerNames, loadVoiceFacts, proposeVoiceAction } from "@/lib/voice-command-server";
import { proposeVoiceEntry } from "@/lib/voice-entry-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const lang = z.string().trim().min(1).max(16).default("en-IN");
const bodySchema = z.union([
  // The tap fallback: a question button, nothing to understand.
  z.object({ ask: z.enum(VOICE_QUESTIONS), lang }),
  z.object({ transcript: z.string().trim().min(1).max(300), lang }),
]);

/** Prompt + tool + answer, rounded up; there is no menu in the prompt. */
const ESTIMATED_TOKENS = 3_500;

/**
 * POST /api/ai/command — `{ transcript, lang }` or `{ ask, lang }` →
 * `{ data: VoiceCommandReply }`. It writes nothing: it answers a question about
 * this store, names a screen to open, or proposes one change (an order, an item, an
 * expense, a price, an offer), which the seller's tap then saves through that screen's
 * own route (lib/voice-command.ts, lib/voice-action.ts, lib/voice-entry.ts).
 *
 * Billing: a known phrase and a tapped question are plain reads, so they work in
 * a locked store. Only the Claude step spends on AI, so only it needs active
 * billing and the token cap.
 *
 * The log line has the command and how it was understood, never the transcript
 * nor the item, order or amount it was about.
 */
export async function POST(req: NextRequest) {
  const startedAt = new Date();
  try {
    const ctx = await requireVendorRole("CASHIER", undefined, req);

    const limiter = getAiLimiterForPlan(ctx.vendor.plan);
    const burst = await limiter.burst.check(ctx.vendor.id);
    if (!burst.ok) return tooManyRequests(burst, "ai-burst");
    const sustained = await limiter.minute.check(ctx.vendor.id);
    if (!sustained.ok) return tooManyRequests(sustained, "ai");

    const body = bodySchema.parse(await req.json());
    const answerLang = replyLang(body.lang);
    const role = ctx.staff.role;
    /** What a change would do; null only when a phrase's name isn't exactly one of ours. */
    const propose = (c: VoiceCommand, exactOnly = false): Promise<VoiceActionAnswer | null> => {
      if (isActionCommand(c)) {
        return proposeVoiceAction(ctx.vendor.id, c, answerLang, { now: startedAt, ...(exactOnly && { exactItemOnly: true }) });
      }
      if (isEntryCommand(c)) {
        return proposeVoiceEntry({ vendor: ctx.vendor, role }, c, answerLang, { now: startedAt, ...(exactOnly && { exactNameOnly: true }) });
      }
      return Promise.resolve(null);
    };

    let action: VoiceActionAnswer | null = null;
    let command: VoiceCommand;
    let via: "tap" | "phrase" | "haiku" | "sonnet";
    if ("ask" in body) {
      command = body.ask === "to_prepare" ? { kind: "to_prepare", day: "today" } : { kind: body.ask };
      via = "tap";
    } else {
      let known = matchKnownPhrase(body.transcript);
      if (known && (isActionCommand(known) || isEntryCommand(known))) {
        // "X is sold out" is only a guess at the item until X is an item's own name.
        action = await propose(known, true);
        if (!action) known = null;
      }
      if (known) {
        command = known;
        via = "phrase";
      } else {
        requireActiveBilling(ctx);
        try {
          requireEnv("ANTHROPIC_API_KEY");
        } catch {
          return NextResponse.json({ error: "voice_unavailable", fallback: "tap" }, { status: 503 });
        }
        const usage = await reserveAnthropicTokens({
          vendorId: ctx.vendor.id,
          plan: ctx.vendor.plan,
          estimatedTokens: ESTIMATED_TOKENS,
        });
        if (!usage.ok) {
          return NextResponse.json({ error: usage.message, code: usage.code }, { status: 402 });
        }
        const transcript = scrubTranscript(body.transcript, await loadBuyerNames(ctx.vendor.id, startedAt));
        try {
          ({ command, tier: via } = await parseVoiceCommand({ transcript, lang: body.lang }));
        } catch (parseErr) {
          // The class only: an SDK message can quote the request.
          console.error("[api/ai/command] Claude parse failed", parseErr instanceof Error ? parseErr.name : "unknown");
          return NextResponse.json({ error: "Internal server error", fallback: "tap" }, { status: 500 });
        }
      }
    }

    const kind = storeKind(ctx.vendor.stallType);
    let reply: VoiceCommandReply;
    if (isPlainCommand(command)) {
      reply = plainReply(command, body.lang, role, kind);
    } else if (isActionCommand(command) || isEntryCommand(command)) {
      action ??= await propose(command);
      if (!action) throw new Error("no answer for a voice change");
      reply = actionReply(command.kind, action, answerLang, role, kind);
    } else {
      reply = factsReply(await loadVoiceFacts(ctx.vendor.id, command, startedAt), body.lang, role, kind);
    }

    logger.info(
      {
        event: "voice_command",
        vendorId: ctx.vendor.id,
        command: command.kind,
        screen: "screen" in command ? command.screen : undefined,
        change: command.kind === "order_step" ? command.step : command.kind === "item_change" ? command.change.type : undefined,
        proposals: action?.proposals.length,
        via,
        lang: answerLang,
        ms: Date.now() - startedAt.getTime(),
      },
      "voice command",
    );

    const res = NextResponse.json({ data: reply });
    res.headers.set("Cache-Control", "no-store");
    if (ctx.setVendorCookie) {
      res.cookies.set("awz_vendor", ctx.setVendorCookie, {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
      });
    }
    return res;
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid input", issues: err.issues }, { status: 400 });
    }
    if (err instanceof SyntaxError) {
      return NextResponse.json({ error: "Invalid input" }, { status: 400 });
    }
    console.error("[api/ai/command]", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
