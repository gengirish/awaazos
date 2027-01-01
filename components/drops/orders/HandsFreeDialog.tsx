"use client";

import {
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  ListChecks,
  Loader2,
  Mic,
  MicOff,
  Square,
  Undo2,
  Volume2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog";
import { useScreenWakeLock } from "@/hooks/useScreenWakeLock";
import { BRAND_NAME } from "@/lib/brand";
import type { BoardOrder } from "@/lib/drops-board";
import {
  canMarkReady,
  currentOrder,
  HANDS_FREE_START,
  handsFreeDue,
  handsFreeListenLang,
  handsFreeQueue,
  handsFreeStep,
  matchHandsFree,
  orderLabel,
  type HandsFreeEvent,
} from "@/lib/hands-free";
import { createHandsFreeListener, type HandsFreeListener, type ListenEnd } from "@/lib/hands-free-listener";
import { canSpeak } from "@/lib/order-voice";
import { cn } from "@/lib/utils";
import type { ReplyLang } from "@/lib/voice-action";
import { replyLang } from "@/lib/voice-command";
import { browserStorage, readVoiceLangOverride, resolveVoiceLang } from "@/lib/voice-lang-pref";
import { pickReplyVoice, speakReply, stopSpeaking } from "@/lib/voice-reply";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The store's saved voice language; this device's own choice wins over it. */
  voiceLang: string;
  /** The board's orders in the source it is narrowed to. Only the To make ones are used. */
  orders: readonly BoardOrder[];
  drops: readonly { id: string; fulfilmentStartsAt: string }[];
  isFrozen: (o: { dropId: string | null }) => boolean;
  /** The board's own action: same request, same checks, same toast. */
  onAction: (orderId: string, action: "mark_ready" | "unready") => Promise<{ ok: boolean }>;
};

const WORDS: { say: string; hindi: string; does: string }[] = [
  { say: "Next", hindi: "अगला", does: "the next order" },
  { say: "Back", hindi: "पिछला", does: "the one before" },
  { say: "Repeat", hindi: "फिर से", does: "read it again" },
  { say: "Ready", hindi: "तैयार", does: "mark it ready. Then say yes or no" },
  { say: "Undo", hindi: "अनडू", does: "take the last ready back" },
  { say: "Total", hindi: "टोटल", does: "everything left" },
  { say: "Stop", hindi: "बंद करो", does: "stop listening" },
];

const MIC_PROBLEM: Record<ListenEnd, string> = {
  blocked: "The microphone is blocked. Allow it for this site, or use the buttons.",
  unsupported: "This browser can't listen. Try Chrome, or use the buttons.",
  offline: "Listening needs internet. Check your connection, or use the buttons.",
  failed: "Listening stopped working. Turn it on again, or use the buttons.",
  idle: "Listening stopped after 20 minutes without a word it knows.",
};

/** In the answers' language if this device can say it, else English: silence is no use with full hands. */
function spokenLang(wanted: ReplyLang): ReplyLang {
  if (!canSpeak()) return wanted;
  return pickReplyVoice(window.speechSynthesis.getVoices(), wanted) ? wanted : "en-IN";
}

/**
 * Hands-free mode (lib/hands-free.ts): the board's To make orders read aloud one at a
 * time and moved along by voice. A view over the board's own rows and its own action,
 * not a second board. Loaded on the first tap, for the /orders budget.
 */
export function HandsFreeDialog({ open, onOpenChange, ...rest }: Props) {
  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent className="h-[100dvh] max-h-[100dvh] rounded-t-none pt-[env(safe-area-inset-top)] md:h-auto md:max-w-xl md:pt-0">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Hands-free</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>Hear each order and say what to do next.</ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        {/* Unmounts with the dialog, which stops the mic and the voice. */}
        <HandsFreePanel {...rest} />
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

function HandsFreePanel({ voiceLang: storeLang, orders, drops, isFrozen, onAction }: Omit<Props, "open" | "onOpenChange">) {
  const [voiceLang] = useState(() => resolveVoiceLang(readVoiceLangOverride(browserStorage()), storeLang));
  const [lang, setLang] = useState<ReplyLang>(() => replyLang(voiceLang));
  const [started, setStarted] = useState(false);
  const [state, setState] = useState(HANDS_FREE_START);
  const [said, setSaid] = useState("");
  const [heard, setHeard] = useState("");
  const [micOn, setMicOn] = useState(false);
  /** An answer is being read out: the mic is off meanwhile. */
  const [speaking, setSpeaking] = useState(false);
  const [problem, setProblem] = useState<ListenEnd | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<Extract<HandsFreeEvent, { kind: "saved" }> | null>(null);

  const queue = useMemo(() => handsFreeQueue(orders, drops), [orders, drops]);
  const live = useRef({ queue, isFrozen, onAction, lang });
  live.current = { queue, isFrozen, onAction, lang };
  const stateRef = useRef(state);
  const savingRef = useRef(false);
  const mounted = useRef(true);
  const listenerRef = useRef<HandsFreeListener | null>(null);
  const speechSeq = useRef(0);

  const speak = useCallback((text: string) => {
    const seq = ++speechSeq.current;
    setSpeaking(true);
    listenerRef.current?.pause();
    speakReply(text, live.current.lang, () => {
      // A newer answer cut this one off: it turns the mic back on.
      if (seq !== speechSeq.current) return;
      setSpeaking(false);
      listenerRef.current?.resume();
    });
  }, []);

  const dispatch = useCallback(
    (event: HandsFreeEvent) => {
      if (savingRef.current) return;
      const now = live.current;
      const step = handsFreeStep(stateRef.current, event, {
        orders: now.queue,
        isFrozen: now.isFrozen,
        lang: now.lang,
        now: new Date(),
      });
      stateRef.current = step.state;
      setState(step.state);
      if (step.say !== null) {
        setSaid(step.say);
        speak(step.say);
      }
      if (step.stop) {
        listenerRef.current?.stop();
        setMicOn(false);
      }
      const save = step.save;
      if (!save) return;
      savingRef.current = true;
      setSaving(true);
      void now.onAction(save.id, save.action).then(({ ok }) => {
        savingRef.current = false;
        if (!mounted.current) return;
        setSaving(false);
        // Answered once the board has put the changed order in its place (the effect below).
        if (ok) setSaved({ kind: "saved", ...save });
        else dispatch({ kind: "not_saved" });
      });
    },
    [speak],
  );

  useEffect(() => {
    if (!saved) return;
    setSaved(null);
    dispatch(saved);
  }, [saved, dispatch]);

  useEffect(() => {
    mounted.current = true;
    const listener = createHandsFreeListener({
      create: () => {
        const Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition;
        return Ctor ? new Ctor() : null;
      },
      lang: handsFreeListenLang(voiceLang),
      onPhrase: (text) => {
        const command = matchHandsFree(text);
        if (!command) return false;
        setHeard(text);
        dispatch(command);
        return true;
      },
      onEnd: (why) => {
        setMicOn(false);
        setProblem(why);
      },
    });
    listenerRef.current = listener;
    return () => {
      mounted.current = false;
      listener.stop();
      listenerRef.current = null;
      stopSpeaking();
    };
  }, [dispatch, voiceLang]);

  // Another app or a locked phone: stop hearing the room, and pick up again on return.
  useEffect(() => {
    if (!micOn) return;
    const onVisibility = () => {
      if (document.visibilityState === "visible") listenerRef.current?.start();
      else listenerRef.current?.stop();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [micOn]);

  useScreenWakeLock(started);

  function listen() {
    setProblem(null);
    setMicOn(true);
    listenerRef.current?.start();
  }

  function start() {
    const speakIn = spokenLang(lang);
    setLang(speakIn);
    live.current.lang = speakIn;
    setStarted(true);
    // Read first, inside the tap (iOS only lets a tap start speech); the mic opens after it.
    dispatch({ kind: "start" });
    listen();
  }

  if (!started) {
    return (
      <>
        <ResponsiveDialogBody className="space-y-4">
          <p className="text-sm">
            {queue.length === 1 ? "1 order" : `${queue.length} orders`} to read, the soonest first. Say one of these
            {voiceLang === "hi-IN" ? "" : " in English"}, or use the buttons:
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            {WORDS.map((w) => (
              <div key={w.say} className="contents">
                <dt className="font-semibold">
                  {w.say}
                  {voiceLang === "hi-IN" ? <span lang="hi-IN"> / {w.hindi}</span> : null}
                </dt>
                <dd className="text-muted-foreground">{w.does}</dd>
              </div>
            ))}
          </dl>
          <p className="flex items-start gap-2 rounded-md border border-border bg-muted/40 p-3 text-sm">
            <Mic className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              While this is on, your browser&apos;s speech service keeps listening to what is said near this device.{" "}
              {BRAND_NAME} doesn&apos;t receive or keep it. Please don&apos;t say customers&apos; names.
            </span>
          </p>
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter>
          <Button type="button" className="min-h-14 w-full text-base" onClick={start}>
            <Mic aria-hidden="true" />
            Start
          </Button>
        </ResponsiveDialogFooter>
      </>
    );
  }

  const order = currentOrder(state, queue);
  const frozen = order ? isFrozen(order) : false;
  const ready = order ? canMarkReady(order, frozen) : false;
  const asking = ready && state.askedAt !== null && order?.id === state.orderId;
  const status = saving ? "Saving…" : speaking ? "Speaking…" : micOn ? "Listening…" : "Not listening";

  return (
    <>
      <ResponsiveDialogBody className="space-y-4" aria-busy={saving}>
        <div className="flex items-center gap-3">
          <span
            className={cn(
              "flex h-11 w-11 shrink-0 items-center justify-center rounded-full",
              micOn && !speaking
                ? "bg-destructive text-destructive-foreground motion-safe:animate-pulse"
                : "bg-muted text-muted-foreground",
            )}
            aria-hidden="true"
          >
            {saving ? (
              <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" />
            ) : speaking ? (
              <Volume2 className="h-5 w-5" />
            ) : micOn ? (
              <Mic className="h-5 w-5" />
            ) : (
              <MicOff className="h-5 w-5" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <p data-testid="hands-free-status" className="text-sm font-semibold">
              {status}
            </p>
            {heard ? (
              <p className="truncate text-sm text-muted-foreground">Heard &ldquo;{heard}&rdquo;</p>
            ) : null}
          </div>
          <Button
            type="button"
            variant="outline"
            className="shrink-0"
            onClick={micOn ? () => dispatch({ kind: "stop" }) : listen}
          >
            {micOn ? <Square aria-hidden="true" /> : <Mic aria-hidden="true" />}
            {micOn ? "Stop listening" : "Listen"}
          </Button>
        </div>

        {problem && !micOn ? (
          <p role="alert" className="flex items-start gap-1.5 text-sm font-medium">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
            <span>{MIC_PROBLEM[problem]}</span>
          </p>
        ) : null}

        {order ? (
          <section aria-label={`Order ${orderLabel(order)}`} className="rounded-lg border border-border p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <h3 className="font-display text-3xl font-bold">Order {orderLabel(order)}</h3>
              <p className="text-sm text-muted-foreground">
                {queue.indexOf(order) + 1} of {queue.length}
              </p>
            </div>
            <p lang={lang} className="text-base font-medium">
              {handsFreeDue(order, lang, new Date())}
            </p>
            <ul className="mt-3 space-y-1.5 text-2xl font-semibold leading-tight">
              {order.items.map((i) => (
                <li key={i.id} className="flex gap-3">
                  <span className="shrink-0 font-mono tabular-nums">{i.qty} ×</span>
                  <span className="min-w-0 break-words">{i.name}</span>
                </li>
              ))}
            </ul>
            {order.notes?.trim() ? (
              <p className="mt-3 whitespace-pre-wrap break-words rounded-md bg-muted/60 p-2 text-base">{order.notes.trim()}</p>
            ) : null}
          </section>
        ) : null}

        {/* Always mounted, so screen readers hear each answer. */}
        <p lang={lang} aria-live="polite" aria-atomic="true" data-testid="hands-free-said" className="text-base">
          {said}
        </p>
      </ResponsiveDialogBody>

      <div className="grid shrink-0 grid-cols-2 gap-2 border-t bg-background px-4 py-3 md:rounded-b-lg md:px-6">
        {asking ? (
          <>
            <Button
              type="button"
              variant="outline"
              className="min-h-16 text-lg"
              disabled={saving}
              onClick={() => dispatch({ kind: "no" })}
            >
              No
            </Button>
            <Button type="button" className="min-h-16 text-lg" disabled={saving} onClick={() => dispatch({ kind: "tap_ready" })}>
              <Check aria-hidden="true" />
              Yes, ready
            </Button>
          </>
        ) : ready ? (
          <Button
            type="button"
            className="col-span-2 min-h-16 text-lg"
            disabled={saving}
            onClick={() => dispatch({ kind: "tap_ready" })}
          >
            <Check aria-hidden="true" />
            Mark ready
          </Button>
        ) : null}
        <Button type="button" variant="outline" className="min-h-14" disabled={saving || !order} onClick={() => dispatch({ kind: "back" })}>
          <ChevronLeft aria-hidden="true" />
          Back
        </Button>
        <Button type="button" variant="outline" className="min-h-14" disabled={saving || !order} onClick={() => dispatch({ kind: "next" })}>
          Next
          <ChevronRight aria-hidden="true" />
        </Button>
        <Button type="button" variant="outline" className="min-h-12" disabled={saving} onClick={() => dispatch({ kind: "repeat" })}>
          <Volume2 aria-hidden="true" />
          Repeat
        </Button>
        <Button type="button" variant="outline" className="min-h-12" disabled={saving} onClick={() => dispatch({ kind: "total" })}>
          <ListChecks aria-hidden="true" />
          Total
        </Button>
        {state.lastReady ? (
          <Button
            type="button"
            variant="outline"
            className="col-span-2 min-h-12"
            disabled={saving}
            onClick={() => dispatch({ kind: "undo" })}
          >
            <Undo2 aria-hidden="true" />
            Undo ready on order {state.lastReady.label}
          </Button>
        ) : null}
      </div>
    </>
  );
}
