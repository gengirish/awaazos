import { ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * Shared bits of the partner forms on /admin/affiliates (AffiliateForm,
 * AffiliatePayoutForm). Not a client module: the server page uses the summary.
 */

/** Ids for one field: the input, and the message line under it. */
export function fieldIds(prefix: string, name: string) {
  return { input: `${prefix}-${name}`, message: `${prefix}-${name}-message` };
}

/**
 * Props for an input with a message line: `aria-invalid` and `aria-describedby`
 * (the line holds the hint, or the error in its place).
 */
export function fieldA11y(prefix: string, name: string, error: string | undefined) {
  const ids = fieldIds(prefix, name);
  return {
    id: ids.input,
    "aria-invalid": error ? (true as const) : undefined,
    "aria-describedby": ids.message,
  };
}

/** Input classes that turn the border red while `aria-invalid` is set. */
export const INVALID_INPUT = "aria-invalid:border-destructive aria-invalid:focus-visible:ring-destructive";

/**
 * The line under a field: the error when there is one, else the hint. It always
 * takes one line, so an error appearing never moves the form, and it is a polite
 * live region, so a screen reader hears the error when it appears.
 */
export function FieldMessage({
  prefix,
  name,
  error,
  hint,
}: {
  prefix: string;
  name: string;
  error?: string;
  hint?: React.ReactNode;
}) {
  return (
    <p
      id={fieldIds(prefix, name).message}
      aria-live="polite"
      className={cn("mt-1 min-h-4 text-xs leading-4", error ? "font-medium text-destructive" : "text-muted-foreground")}
    >
      {error ?? hint ?? ""}
    </p>
  );
}

/**
 * A partner card's disclosure row ("Record a payout", "Edit details and terms"):
 * the native <details>/<summary>, so Enter and Space still open it, with a
 * chevron that turns when open, a hover wash and a visible focus ring. Put it
 * directly in a `<details>`.
 *
 * The chevron turns on its own `<details>` only (`details[open] > summary > svg`),
 * not `group-open:`: the archived section nests these inside another open
 * `<details>`, which would turn every closed chevron inside it.
 */
export function PartnerSummary({ children }: { children: React.ReactNode }) {
  return (
    <summary className="-mx-2 flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-md px-2 text-sm font-medium text-foreground transition-colors hover:bg-muted/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none [&::-webkit-details-marker]:hidden">
      <span>{children}</span>
      <ChevronDown
        className="h-5 w-5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none [details[open]>summary>&]:rotate-180"
        aria-hidden="true"
      />
    </summary>
  );
}
