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
import { MENU_CHANGED_EVENT } from "@/lib/menu-events";
import { PUSH_ARRIVED_EVENT, type PushArrivedDetail } from "@/lib/order-voice";
import type { StoreKind } from "@/lib/store-vocabulary";
import { cn } from "@/lib/utils";
import { voiceActionRequest, type VoiceAction, type VoiceProposal } from "@/lib/voice-action";
import {
  exampleChange,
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

type Saved = "saved" | "refused" | "unsure";

/**
 * Save a change the seller confirmed, through the order's, item's, expense's or offer's
 * own route. `unsure`: no clear answer came back, so it may have been saved. It is never
 * sent again from here: a second "add 10" would add 20, a second expense would count twice.
 */
async function saveAction(action: VoiceAction): Promise<Saved> {
  const { url, method, body } = voiceActionRequest(action);
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return "unsure";
  }
  if (res.status >= 500) return "unsure";
  return res.ok ? "saved" : "refused";
}

/**
 * An open Orders or Menu screen reads its rows again, as it does after its own changes.
 * `refresh` is the router's, for the server-rendered Profit and Offers screens.
 */
function refreshOpenScreen(action: VoiceAction, refresh: () => void) {
  switch (action.type) {
    case "order": {
      const detail: PushArrivedDetail = { kind: "order", announced: true };
      window.dispatchEvent(new CustomEvent(PUSH_ARRIVED_EVENT, { detail }));
      return;
    }
    case "availability":
    case "stock":
    case "price":
    case "purchase":
      window.dispatchEvent(new Event(MENU_CHANGED_EVENT));
      return;
    case "expense":
    case "offer_start":
    case "offer_switch":
      refresh();
  }
}

const SAVE_PROBLEM: Record<Exclude<Saved, "saved">, string> = {
  refused: "Not saved. It may have changed since. Check it on the screen.",
  unsure: "We couldn't tell if that was saved. Check it on the screen before trying again.",
};

/**
 * Ask a question, open a screen or change something by voice. Opening the
 * sheet starts listening, so it is one tap and speak. Every question is a button
 * too (the tap fallback); changes have theirs on their own screens. A
 * change is saved only by tapping its button here (lib/voice-action.ts rule 1).
 */
export function VoiceCommandSheet({ open, onOpenChange, ...rest }: VoiceCommandSheetProps) {
  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Ask by voice</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            Ask about your orders, or say what changed: an order, stock, a price, an expense or an offer. You check every
            change before it is saved. Please don&apos;t say customers&apos; names.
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
  /** The change waiting for a yes: the only one proposed, or the one picked. */
  const [pending, setPending] = useState<VoiceProposal | null>(null);
  const [saving, setSaving] = useState(false);
  const [outcome, setOutcome] = useState<{ result: Saved; done: string } | null>(null);
  /** Leaving for a screen: "Opening Orders" should finish; any other close stops the voice. */
  const leaving = useRef(false);
  const mounted = useRef(true);

  const show = useCallback(
    (r: VoiceCommandReply) => {
      setReply(r);
      setPending(r.proposals.length === 1 ? r.proposals[0]! : null);
      setOutcome(null);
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
  const busy = state === "transcribing" || state === "parsing" || asking !== null || saving;
  const error = askError ?? (state === "error" ? dictation.error : null);

  function toggleMic() {
    if (listening) {
      stop();
      return;
    }
    if (busy || !online) return;
    clearAnswer();
    start();
  }

  function clearAnswer() {
    stopSpeaking();
    setReply(null);
    setPending(null);
    setOutcome(null);
    setAskError(null);
  }

  async function confirmChange(proposal: VoiceProposal) {
    if (saving) return;
    stopSpeaking();
    setSaving(true);
    const result = await saveAction(proposal.action);
    // Even if the sheet was closed meanwhile: the screen under it shows the old row.
    if (result !== "refused") refreshOpenScreen(proposal.action, router.refresh);
    if (!mounted.current) return;
    setSaving(false);
    setPending(null);
    setOutcome({ result, done: proposal.done });
    if (result === "saved" && reply && readVoiceReplyPref()) speakReply(proposal.done, reply.lang);
  }

  async function ask(question: VoiceQuestion) {
    reset();
    clearAnswer();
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
      : saving
        ? "Saving…"
        : busy
          ? "Checking…"
          : pending
            ? "Check it, then tap yes."
            : reply
              ? "Tap the mic to speak again."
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
                {voiceLangLabel(voiceLang)}. For example: <span lang={voiceLang}>&ldquo;{examplePhrase(voiceLang)}&rdquo;</span> or{" "}
                <span lang={voiceLang}>&ldquo;{exampleChange(voiceLang)}&rdquo;</span>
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
              {outcome?.result === "saved" ? outcome.done : outcome ? SAVE_PROBLEM[outcome.result] : (pending?.title ?? reply.text)}
            </p>
            {pending ? (
              <ul lang={reply.lang} className="mt-1 space-y-1 text-sm text-muted-foreground">
                {pending.details.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            ) : null}
            {reply.link && !reply.go && !pending ? (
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

      {pending ? (
        <div className="grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-12 whitespace-normal"
            disabled={saving}
            onClick={clearAnswer}
          >
            No
          </Button>
          <Button
            type="button"
            className="min-h-12 whitespace-normal"
            disabled={saving || !online}
            onClick={() => void confirmChange(pending)}
          >
            {pending.label}
          </Button>
        </div>
      ) : reply && reply.proposals.length > 1 && !outcome ? (
        <ul aria-label="Choose one" className="grid gap-2">
          {reply.proposals.map((p) => (
            // Each choice changes something else, so its action names it.
            <li key={JSON.stringify(p.action)}>
              <Button
                type="button"
                variant="outline"
                className="h-auto min-h-12 w-full flex-col items-start gap-0.5 whitespace-normal py-2 text-left"
                onClick={() => {
                  stopSpeaking();
                  setPending(p);
                }}
              >
                <span lang={reply.lang}>{p.title}</span>
                {p.details[0] ? (
                  <span lang={reply.lang} className="text-xs font-normal text-muted-foreground">
                    {p.details[0]}
                  </span>
                ) : null}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}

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
                disabled={asking !== null || saving || !online}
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
