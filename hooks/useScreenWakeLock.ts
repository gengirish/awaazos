"use client";

import { useEffect } from "react";

/**
 * Keeps the screen on while `active`. Feature-detected and silent:
 * no Wake Lock (Firefox, older Safari, an insecure origin) just means the
 * phone may dim as usual. The browser drops the lock when the tab is hidden,
 * so it is asked for again on return.
 */
export function useScreenWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || typeof navigator === "undefined" || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;

    const request = async () => {
      try {
        const next = await navigator.wakeLock.request("screen");
        if (cancelled) void next.release().catch(() => undefined);
        else lock = next;
      } catch {
        // Battery saver, permissions policy, hidden tab: carry on without it.
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible" && (!lock || lock.released)) void request();
    };

    void request();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release().catch(() => undefined);
    };
  }, [active]);
}
