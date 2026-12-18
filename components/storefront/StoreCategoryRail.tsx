"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";

import { useStoreSearchMatch } from "@/components/storefront/StoreSearch";

/**
 * The store page's left category rail: one entry per menu category, fixed on
 * the left while the items scroll beside it (phones too, like a quick-commerce
 * app). A tap is a plain `#anchor` link to the category's heading
 * (`CategoryHeading`); the entry for the heading the buyer is reading is
 * highlighted (`aria-current`) and kept in view inside the rail.
 *
 * It follows the headings that are on the page: a search hides the entries of
 * emptied categories, and a sort (one list, no headings) hides the whole rail,
 * so it never offers a link that goes nowhere. Scroll listener only, no timer.
 */

export type CategoryRailEntry = {
  /** The heading's id (`categoryAnchor`). */
  anchor: string;
  label: string;
  /** The category's first photo, else its first emoji; display only. */
  imageUrl: string | null;
  emoji: string | null;
};

/**
 * Where a heading counts as "being read": just under the sticky top bar
 * (61 px) — the headings' own `scroll-mt-20` lands them at 80 px.
 */
const READ_LINE_PX = 96;

export function StoreCategoryRail({ entries }: { entries: CategoryRailEntry[] }) {
  // Before mount every entry is shown (the server render has every heading).
  const [present, setPresent] = useState<ReadonlySet<string> | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const railRef = useRef<HTMLElement>(null);
  // Changes with the search terms, so the headings are looked up again.
  const matches = useStoreSearchMatch();

  const update = useCallback(() => {
    let current: string | null = null;
    let first: string | null = null;
    let lastOnScreen: string | null = null;
    const found = new Set<string>();
    for (const { anchor } of entries) {
      const heading = document.getElementById(anchor);
      if (!heading) continue;
      found.add(anchor);
      first ??= anchor;
      const top = heading.getBoundingClientRect().top;
      if (top <= READ_LINE_PX) current = anchor;
      if (top < window.innerHeight) lastOnScreen = anchor;
    }
    // At the bottom of the page the last categories can never reach the read
    // line: the lowest heading on screen is the one the buyer is reading
    // (and the one they just tapped).
    const root = document.documentElement;
    if (window.scrollY > 0 && window.innerHeight + window.scrollY >= root.scrollHeight - 2) {
      current = lastOnScreen ?? current;
    }
    setPresent((prev) => (prev && prev.size === found.size && [...found].every((a) => prev.has(a)) ? prev : found));
    setActive(current ?? first);
  }, [entries]);

  // Headings appear and vanish with search and sort; all DOM changes of a
  // render are committed before effects run, so this sees the new list.
  useEffect(() => {
    update();
  }, [update, matches]);

  // The sort lives in another component; it flags <html> when it changes.
  useEffect(() => {
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-catalogue-sorted"] });
    return () => observer.disconnect();
  }, [update]);

  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [update]);

  // Keep the highlighted entry inside the rail's own scroll, never the page's.
  useEffect(() => {
    const rail = railRef.current;
    if (!rail || !active) return;
    const link = rail.querySelector<HTMLElement>(`[data-anchor="${CSS.escape(active)}"]`);
    if (!link) return;
    const top = link.offsetTop - rail.offsetTop;
    if (top < rail.scrollTop || top + link.offsetHeight > rail.scrollTop + rail.clientHeight) {
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      rail.scrollTo({ top: top - rail.clientHeight / 3, behavior: reduce ? "auto" : "smooth" });
    }
  }, [active]);

  const shown = present ? entries.filter((e) => present.has(e.anchor)) : entries;
  if (shown.length === 0) return null;

  return (
    <nav
      ref={railRef}
      aria-label="Categories"
      // 61 px = the sticky top bar (py-2 + 44 px row + 1 px border). The bottom
      // padding lets the last entries scroll clear of the cart bar.
      className="sticky top-[61px] z-10 -ml-4 mr-3 max-h-[calc(100dvh-61px)] w-[76px] shrink-0 self-start overflow-y-auto overscroll-contain border-r border-border/60 bg-background/90 pb-28 scrollbar-none sm:ml-0 sm:mr-6 sm:w-44 sm:rounded-2xl sm:border sm:pb-3 [&::-webkit-scrollbar]:hidden"
    >
      <ul className="flex flex-col">
        {shown.map((entry) => {
          const isActive = entry.anchor === active;
          return (
            <li key={entry.anchor}>
              <a
                href={`#${entry.anchor}`}
                data-anchor={entry.anchor}
                aria-current={isActive ? "location" : undefined}
                onClick={() => setActive(entry.anchor)}
                className={`relative flex min-h-11 flex-col items-center gap-1 px-1.5 py-2.5 text-center text-[11px] leading-tight transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary sm:flex-row sm:gap-2.5 sm:px-3 sm:text-left sm:text-sm ${
                  isActive
                    ? "bg-primary/10 font-bold text-primary"
                    : "font-semibold text-muted-foreground hover:bg-primary/5 hover:text-foreground"
                }`}
              >
                {/* The bar beside the active entry: the highlight is not colour alone. */}
                <span
                  aria-hidden="true"
                  className={`absolute inset-y-1.5 left-0 w-1 rounded-r-full bg-primary ${isActive ? "" : "invisible"}`}
                />
                <RailThumb entry={entry} />
                <span className="line-clamp-3 break-words sm:line-clamp-2">{entry.label}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function RailThumb({ entry }: { entry: CategoryRailEntry }) {
  if (entry.imageUrl) {
    return (
      <Image
        src={entry.imageUrl}
        alt=""
        width={44}
        height={44}
        className="h-11 w-11 shrink-0 rounded-xl bg-muted object-cover ring-1 ring-border/60 sm:h-8 sm:w-8 sm:rounded-lg"
      />
    );
  }
  if (entry.emoji) {
    return (
      <span
        aria-hidden="true"
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-muted text-2xl leading-none sm:h-8 sm:w-8 sm:rounded-lg sm:text-lg"
      >
        {entry.emoji}
      </span>
    );
  }
  return null;
}
