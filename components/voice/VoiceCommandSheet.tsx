"use client";

import { AlertCircle, ArrowRight, Loader2, Mic, Square } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog";
import { Switch } from "@/components/ui/switch";
import { useOnline } from "@/hooks/useOnline";
import { useVoiceDictation, type DictationError } from "@/hooks/useVoiceDictation";
import type { StoreKind } from "@/lib/store-vocabulary";
import { cn } from "@/lib/utils";
import {
  examplePhrase,
  questionLabel,
  VOICE_QUESTIONS,
  type VoiceCommandReply,
  type VoiceQuestion,
} from "@/lib/voice-command";
import { browserStorage, readVoiceLangOverride, resolveVoiceLang, voiceLangLabel } from "@/lib/voice-lang-pref";
import { readVoiceReplyPref, speakReply, stopSpeaking, writeVoiceReplyPref } from "@/lib/voice-reply";

export type VoiceCommandSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The store's saved language; this device's own choice (the counter's badge) wins over it. */
  voiceLang: string;
  storeKind: StoreKind;
};

/** A question is short; the recorder path (Kannada) has no other way to know it ended. */
const MAX_TAKE_MS = 10_000;

const TAP_HINT = "tap a question below";

const ERROR_MESSAGES: Record<string, string> = {
  voice_unavailable: `Voice isn't available right now. You can still ${TAP_HINT}.`,
  plan_limit: `Voice limit reached for your plan. You can still ${TAP_HINT}.`,
  billing_locked: `Voice is paused until you subscribe. You can still ${TAP_HINT}.`,
  rate_limited: "Too many tries. Wait a minute and try again.",
  mic_denied: `Microphone blocked. Allow mic access, or ${TAP_HINT}.`,
  stt_unsupported: `This browser can't take voice input. You can still ${TAP_HINT}.`,
  lang_not_supported_stt: `This browser can't hear your language. Try Chrome, or ${TAP_HINT}.`,
  network_error: "No internet. Check your connection and try again.",
  empty_transcript: `Didn't hear anything. Tap the mic and speak, or ${TAP_HINT}.`,
  no_speech_detected: `Didn't hear anything. Tap the mic and speak, or ${TAP_HINT}.`,
};

function errorMessage(code: DictationError): string {
  return ERROR_MESSAGES[code] ?? `That didn't work. Try again, or ${TAP_HINT}.`;
}

type Asked = { reply: VoiceCommandReply } | { error: DictationError };

async function postCommand(body: { transcript: string } | { ask: VoiceQuestion }, lang: string): Promise<Asked> {
  let res: Response;
  try {
    res = await fetch("/api/ai/command", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, lang }),
    });
  } catch {
    return { error: "network_error" };
  }
  const json = (await res.json().catch(() => ({}))) as { data?: VoiceCommandReply; error?: string };
  if (res.ok && json.data) return { reply: json.data };
  if (res.status === 402) return { error: json.error === "billing_locked" ? "billing_locked" : "plan_limit" };
  if (res.status === 429) return { error: "rate_limited" };
  if (res.status === 503) return { error: "voice_unavailable" };
  return { error: "command_failed" };
}

/**
 * Ask a question or open a screen by voice. Opening the sheet starts listening,
 * so it is one tap and speak. Every question is a button too (the tap fallback).
 */
export function VoiceCommandSheet({ open, onOpenChange, ...rest }: VoiceCommandSheetProps) {
  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Ask by voice</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            Ask about your orders, or say a screen to open. Please don&apos;t say customers&apos; names.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        {/* Unmounts with the dialog, which releases the mic. */}
        <VoiceCommandPanel {...rest} onDone={() => onOpenChange(false)} />
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

function VoiceCommandPanel({
  voiceLang: storeLang,
  storeKind,
  onDone,
}: Pick<VoiceCommandSheetProps, "voiceLang" | "storeKind"> & { onDone: () => void }) {
  const router = useRouter();
  const online = useOnline();
  const [voiceLang] = useState(() => resolveVoiceLang(readVoiceLangOverride(browserStorage()), storeLang));
  const [speakAnswers, setSpeakAnswers] = useState(readVoiceReplyPref);
  const [reply, setReply] = useState<VoiceCommandReply | null>(null);
  const [asking, setAsking] = useState<VoiceQuestion | null>(null);
  const [askError, setAskError] = useState<DictationError | null>(null);
  /** Leaving for a screen: "Opening Orders" should finish; any other close stops the voice. */
  const leaving = useRef(false);
  const mounted = useRef(true);

  const show = useCallback(
    (r: VoiceCommandReply) => {
      setReply(r);
      if (readVoiceReplyPref()) speakReply(r.speech, r.lang);
      if (r.go && r.link) {
        leaving.current = true;
        router.push(r.link.href);
        onDone();
      }
    },
    [onDone, router],
  );

  const onTranscript = useCallback(
    async (transcript: string): Promise<DictationError | void> => {
      const result = await postCommand({ transcript: transcript.slice(0, 300) }, voiceLang);
      if (!mounted.current) return;
      if ("error" in result) return result.error;
      show(result.reply);
    },
    [show, voiceLang],
  );

  const dictation = useVoiceDictation({ voiceLang, onTranscript, maxMs: MAX_TAKE_MS, continuous: false });
  const { state, transcript, start, stop, reset } = dictation;

  // Listen as soon as the sheet opens. The timeout lets React's development
  // double mount cancel the first start instead of leaving it half stopped.
  const startRef = useRef(start);
  const onlineRef = useRef(online);
  useEffect(() => {
    mounted.current = true;
    const t = window.setTimeout(() => {
      if (onlineRef.current) startRef.current();
    }, 0);
    return () => {
      mounted.current = false;
      window.clearTimeout(t);
      if (!leaving.current) stopSpeaking();
    };
  }, []);

  const listening = state === "listening";
  const busy = state === "transcribing" || state === "parsing" || asking !== null;
  const error = askError ?? (state === "error" ? dictation.error : null);

  function toggleMic() {
    if (listening) {
      stop();
      return;
    }
    if (busy || !online) return;
    stopSpeaking();
    setReply(null);
    setAskError(null);
    start();
  }

  async function ask(question: VoiceQuestion) {
    reset();
    stopSpeaking();
    setReply(null);
    setAskError(null);
    setAsking(question);
    const result = await postCommand({ ask: question }, voiceLang);
    if (!mounted.current) return;
    setAsking(null);
    if ("error" in result) setAskError(result.error);
    else show(result.reply);
  }

  function changeSpeakAnswers(on: boolean) {
    setSpeakAnswers(on);
    writeVoiceReplyPref(on);
    if (!on) stopSpeaking();
  }

  const status = !online
    ? "Voice needs internet. Check your connection."
    : listening
      ? "Listening…"
      : busy
        ? "Checking…"
        : reply
          ? "Tap the mic to ask again."
          : "Tap the mic and speak.";

  return (
    <ResponsiveDialogBody className="space-y-4" aria-busy={busy}>
      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={toggleMic}
          disabled={busy || !online}
          aria-label={listening ? "Stop listening" : "Start listening"}
          className={cn(
            "flex h-20 w-20 shrink-0 items-center justify-center rounded-full shadow-md ring-4 ring-transparent focus-visible:outline-hidden focus-visible:ring-ring motion-safe:transition-colors",
            !online
              ? "cursor-not-allowed bg-muted text-muted-foreground"
              : listening
                ? "bg-destructive text-destructive-foreground ring-destructive/30 motion-safe:animate-pulse"
                : busy
                  ? "cursor-wait bg-purple-600 text-white dark:bg-purple-700"
                  : "bg-primary text-primary-foreground",
          )}
        >
          {listening ? (
            <Square className="h-6 w-6 fill-current" aria-hidden="true" />
          ) : busy ? (
            <Loader2 className="h-7 w-7 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            <Mic className="h-7 w-7" aria-hidden="true" />
          )}
        </button>
        <div className="min-w-0">
          <p aria-live="polite" className="text-sm font-medium">
            {status}
          </p>
          <p className="text-sm text-muted-foreground">
            {transcript ? (
              <span lang={voiceLang}>&ldquo;{transcript}&rdquo;</span>
            ) : (
              <>
                {voiceLangLabel(voiceLang)}. For example: <span lang={voiceLang}>&ldquo;{examplePhrase(voiceLang)}&rdquo;</span>
              </>
            )}
          </p>
        </div>
      </div>

      {/* Always mounted, so screen readers hear the answer when it lands. */}
      <div aria-live="polite" aria-atomic="true">
        {reply ? (
          <div className="rounded-md border border-border bg-muted/40 p-3">
            <p lang={reply.lang} data-testid="voice-command-answer" className="text-base font-semibold">
              {reply.text}
            </p>
            {reply.link && !reply.go ? (
              <Link
                href={reply.link.href}
                onClick={onDone}
                className="mt-1 inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-primary underline-offset-4 hover:underline"
              >
                Open {reply.link.label}
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            ) : null}
          </div>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="flex items-start gap-1.5 text-sm font-medium">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
          <span>{errorMessage(error)}</span>
        </p>
      ) : null}

      <div>
        <h3 id="voice-questions" className="text-sm font-medium">
          Or tap a question
        </h3>
        <ul aria-labelledby="voice-questions" className="mt-2 grid gap-2">
          {VOICE_QUESTIONS.map((q) => (
            <li key={q}>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 w-full justify-start whitespace-normal text-left"
                disabled={asking !== null || !online}
                onClick={() => void ask(q)}
              >
                {questionLabel(q, storeKind)}
              </Button>
            </li>
          ))}
        </ul>
      </div>

      <label className="flex min-h-11 items-center justify-between gap-3 text-sm">
        <span>Read answers aloud</span>
        <Switch checked={speakAnswers} onCheckedChange={changeSpeakAnswers} />
      </label>
    </ResponsiveDialogBody>
  );
}
