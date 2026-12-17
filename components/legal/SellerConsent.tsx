import Link from "next/link";

import { BRAND_NAME } from "@/lib/brand";

/**
 * The two things a person agrees to, worded once for every form that makes an account
 * (sign-up, keeping a /try store, a claim link, a partner's sign-in link). Rules in lib/legal-consent.ts.
 * The tick's words stay clear of the form's own field labels ("Email", "Phone", "Your name"),
 * so a label lookup finds one field: tests and screen readers both rely on it.
 */

const linkClass = "font-medium text-primary underline";

/** First tick: the Terms. A partner sells nothing, so their line stops at the Terms. */
export function TermsConsentText({ partner = false }: { partner?: boolean }) {
  return (
    <>
      I&apos;m 18 or older and agree to the{" "}
      <Link href="/legal/terms" target="_blank" rel="noopener" className={linkClass}>
        Terms
      </Link>
      .{partner ? null : " I am responsible for what I sell."}
    </>
  );
}

/** Second tick: our use of the person's own details (a partner's account pays them, it has no store). */
export function DetailsConsentText({ partner = false }: { partner?: boolean }) {
  return (
    <>
      {partner
        ? `I agree to ${BRAND_NAME} using my name and contact details to run my partner account, pay me and get in touch about it, as the `
        : `I agree to ${BRAND_NAME} using my name and contact details to run my account and store, bill me and get in touch about them, as the `}
      <Link href="/legal/privacy" target="_blank" rel="noopener" className={linkClass}>
        Privacy Policy
      </Link>{" "}
      says.
    </>
  );
}

/** A claim link has no ticks: the same two lines sit under its button. */
export function ClaimConsentLines() {
  return (
    <div className="space-y-2 text-xs text-muted-foreground">
      <p>
        By claiming, you confirm you&apos;re 18 or older and agree to the{" "}
        <Link href="/legal/terms" target="_blank" rel="noopener" className={linkClass}>
          Terms
        </Link>
        . You are responsible for what you sell.
      </p>
      <p>
        You also agree to {BRAND_NAME} using your name and contact details to run your account and store, bill you and
        get in touch about them, as the{" "}
        <Link href="/legal/privacy" target="_blank" rel="noopener" className={linkClass}>
          Privacy Policy
        </Link>{" "}
        says.
      </p>
    </div>
  );
}
