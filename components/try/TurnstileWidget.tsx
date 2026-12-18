"use client";

import Script from "next/script";
import { useCallback, useEffect, useRef, useState } from "react";

import { TRY_TURNSTILE_ACTION } from "@/lib/try-store-shared";

/** The slice of Cloudflare's `window.turnstile` this widget uses. */
type TurnstileApi = {
  render: (
    el: HTMLElement,
    opts: {
      sitekey: string;
      action?: string;
      appearance?: "always" | "execute" | "interaction-only";
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": () => void;
    },
  ) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/**
 * Cloudflare Turnstile for /try (server check: lib/turnstile.ts). Shows nothing unless
 * Cloudflare wants an interaction, so most visitors never see a puzzle.
 *
 * A token is single-use: the parent bumps `resetKey` after every submit, which asks for a
 * fresh one. `onToken(null)` means there is no usable token (expired, error, resetting).
 * Needs `challenges.cloudflare.com` in script-src and frame-src (next.config.mjs CSP).
 */
export function TurnstileWidget({
  siteKey,
  resetKey,
  onToken,
  onError,
}: {
  siteKey: string;
  resetKey: number;
  onToken: (token: string | null) => void;
  onError: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const [loaded, setLoaded] = useState(() => typeof window !== "undefined" && Boolean(window.turnstile));
  // Latest callbacks without re-rendering the widget when the parent re-renders.
  const handlers = useRef({ onToken, onError });
  handlers.current = { onToken, onError };

  const mount = useCallback(() => {
    if (!box.current || !window.turnstile || widgetId.current) return;
    widgetId.current = window.turnstile.render(box.current, {
      sitekey: siteKey,
      action: TRY_TURNSTILE_ACTION,
      appearance: "interaction-only",
      callback: (token) => handlers.current.onToken(token),
      "expired-callback": () => handlers.current.onToken(null),
      "error-callback": () => {
        handlers.current.onToken(null);
        handlers.current.onError();
      },
    });
  }, [siteKey]);

  useEffect(() => {
    if (loaded) mount();
  }, [loaded, mount]);

  useEffect(() => {
    return () => {
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = null;
    };
  }, []);

  const firstReset = useRef(true);
  useEffect(() => {
    if (firstReset.current) {
      firstReset.current = false;
      return;
    }
    if (widgetId.current && window.turnstile) {
      handlers.current.onToken(null);
      window.turnstile.reset(widgetId.current);
    }
  }, [resetKey]);

  return (
    <>
      <Script src={SCRIPT_SRC} strategy="afterInteractive" onReady={() => setLoaded(true)} onError={() => onError()} />
      <div ref={box} />
    </>
  );
}
