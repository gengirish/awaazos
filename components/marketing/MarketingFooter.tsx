import { Instagram, Mail, MessageCircle } from "lucide-react";
import Link from "next/link";

import { InstallAppButton } from "@/components/marketing/InstallAppButton";
import { BRAND_NAME } from "@/lib/brand";
import { SUPPORT_EMAIL, SUPPORT_INSTAGRAM_HANDLE } from "@/lib/business-contact";
import { SUPPORT_INSTAGRAM_URL, SUPPORT_MAILTO, supportWhatsappUrl } from "@/lib/support-contact";

const channelLink =
  "inline-flex min-h-12 items-center gap-2 font-medium text-awaaz-charcoal underline-offset-4 outline-hidden hover:text-awaaz-orange hover:underline focus-visible:ring-2 focus-visible:ring-awaaz-orange focus-visible:ring-offset-2";

export function MarketingFooter() {
  return (
    <footer className="border-t border-border bg-awaaz-cream/50">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-10 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex flex-col gap-1 text-sm text-awaaz-charcoal/80">
          <p className="font-medium text-awaaz-charcoal">An IntelliForge AI product</p>
          <p>Need help? WhatsApp, email or follow us:</p>
          <ul aria-label={`Reach ${BRAND_NAME}`} className="flex flex-wrap gap-x-5">
            <li>
              <a href={supportWhatsappUrl("about")} target="_blank" rel="noopener noreferrer" className={channelLink}>
                <MessageCircle className="size-4 shrink-0" aria-hidden="true" />
                WhatsApp us
              </a>
            </li>
            <li>
              <a href={SUPPORT_MAILTO} className={channelLink}>
                <Mail className="size-4 shrink-0" aria-hidden="true" />
                {SUPPORT_EMAIL}
              </a>
            </li>
            <li>
              <a href={SUPPORT_INSTAGRAM_URL} target="_blank" rel="noopener noreferrer" className={channelLink}>
                <Instagram className="size-4 shrink-0" aria-hidden="true" />
                <span>
                  <span className="sr-only">Instagram </span>@{SUPPORT_INSTAGRAM_HANDLE}
                </span>
              </a>
            </li>
          </ul>
          <div>
            <InstallAppButton hint />
          </div>
          <p className="text-sm text-muted-foreground">
            © {new Date().getFullYear()} {BRAND_NAME}. All rights reserved.
          </p>
        </div>
        <nav
          aria-label="Footer"
          className="flex flex-wrap gap-x-6 gap-y-2 text-sm"
        >
          <Link
            href="/contact"
            className="inline-flex min-h-11 min-w-11 items-center font-medium text-awaaz-charcoal/80 underline-offset-4 outline-hidden hover:text-awaaz-orange hover:underline focus-visible:ring-2 focus-visible:ring-awaaz-orange focus-visible:ring-offset-2"
          >
            Contact us
          </Link>
          <Link
            href="/legal/privacy"
            className="inline-flex min-h-11 min-w-11 items-center font-medium text-awaaz-charcoal/80 underline-offset-4 outline-hidden hover:text-awaaz-orange hover:underline focus-visible:ring-2 focus-visible:ring-awaaz-orange focus-visible:ring-offset-2"
          >
            Privacy
          </Link>
          <Link
            href="/legal/terms"
            className="inline-flex min-h-11 min-w-11 items-center font-medium text-awaaz-charcoal/80 underline-offset-4 outline-hidden hover:text-awaaz-orange hover:underline focus-visible:ring-2 focus-visible:ring-awaaz-orange focus-visible:ring-offset-2"
          >
            Terms
          </Link>
          <Link
            href="/legal/refund"
            className="inline-flex min-h-11 min-w-11 items-center font-medium text-awaaz-charcoal/80 underline-offset-4 outline-hidden hover:text-awaaz-orange hover:underline focus-visible:ring-2 focus-visible:ring-awaaz-orange focus-visible:ring-offset-2"
          >
            Refunds
          </Link>
          <Link
            href="/legal/dpdp-rights"
            className="inline-flex min-h-11 min-w-11 items-center font-medium text-awaaz-charcoal/80 underline-offset-4 outline-hidden hover:text-awaaz-orange hover:underline focus-visible:ring-2 focus-visible:ring-awaaz-orange focus-visible:ring-offset-2"
          >
            DPDP rights
          </Link>
        </nav>
      </div>
    </footer>
  );
}
