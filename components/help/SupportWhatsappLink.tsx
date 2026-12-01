import { MessageCircle } from "lucide-react";

import { supportWhatsappUrl, type SupportTopic } from "@/lib/support-contact";
import { cn } from "@/lib/utils";

/**
 * "WhatsApp support" after a sentence that sends the seller to us (a payment we
 * couldn't match, online payments not switched on, a reset email that didn't
 * arrive). Opens their own WhatsApp with a first message for the topic
 * (lib/support-contact.ts). Plain markup, so client components can use it.
 */
export function SupportWhatsappLink({
  topic,
  storeSlug,
  className,
}: {
  topic: SupportTopic;
  storeSlug?: string | null;
  className?: string;
}) {
  return (
    <a
      href={supportWhatsappUrl(topic, storeSlug)}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "inline-flex min-h-11 items-center gap-1.5 font-medium text-primary underline underline-offset-4 outline-hidden hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      <MessageCircle className="size-4 shrink-0" aria-hidden="true" />
      WhatsApp support
    </a>
  );
}
