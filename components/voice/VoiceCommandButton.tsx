"use client";

import { useState, type ComponentType } from "react";
import { usePathname } from "next/navigation";
import { Loader2, Mic } from "lucide-react";
import { toast } from "sonner";

import type { VoiceCommandSheetProps } from "@/components/voice/VoiceCommandSheet";
import { primeSpeech } from "@/lib/order-voice";
import type { StoreKind } from "@/lib/store-vocabulary";

/**
 * Screens with a mic of their own that fills that screen, and a bar across the
 * bottom: a second mic there would be the wrong one to tap half the time.
 */
const OWN_MIC = /^\/(?:pos|drops\/new|drops\/[^/]+\/edit)(?:\/|$)/;

/**
 * The floating "Ask by voice" button on the seller's screens (lib/voice-command.ts).
 * The sheet, the dictation hook and the answers load on the first tap, so every
 * screen carries only this button.
 */
export function VoiceCommandButton({ voiceLang, storeKind }: { voiceLang: string; storeKind: StoreKind }) {
  const pathname = usePathname() ?? "";
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [Sheet, setSheet] = useState<ComponentType<VoiceCommandSheetProps> | null>(null);

  async function openSheet() {
    // Inside the tap: iOS only lets a page speak later if its first utterance was user-started.
    primeSpeech();
    if (!Sheet) {
      setLoading(true);
      try {
        const mod = await import("@/components/voice/VoiceCommandSheet");
        setSheet(() => mod.VoiceCommandSheet);
      } catch {
        toast.error("Voice needs internet. Check your connection and try again.");
        return;
      } finally {
        setLoading(false);
      }
    }
    setOpen(true);
  }

  if (OWN_MIC.test(pathname)) return null;

  return (
    <>
      {/* Room to scroll the last row of any page clear of the button. */}
      <div aria-hidden="true" className="h-20 print:hidden" />
      <button
        type="button"
        onClick={() => void openSheet()}
        aria-label="Ask by voice"
        aria-haspopup="dialog"
        aria-busy={loading}
        data-testid="voice-command-button"
        className="app-shell-chrome fixed bottom-[calc(var(--app-bottom-inset,0px)+4.5rem)] right-[max(1rem,env(safe-area-inset-right))] z-20 flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg ring-2 ring-background focus-visible:outline-hidden focus-visible:ring-4 focus-visible:ring-ring"
      >
        {loading ? (
          <Loader2 className="h-6 w-6 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        ) : (
          <Mic className="h-6 w-6" aria-hidden="true" />
        )}
      </button>
      {Sheet ? <Sheet open={open} onOpenChange={setOpen} voiceLang={voiceLang} storeKind={storeKind} /> : null}
    </>
  );
}
