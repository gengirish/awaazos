import { ChevronDown, QrCode } from "lucide-react";
import Image from "next/image";

import { cn } from "@/lib/utils";

/**
 * The seller's own UPI QR picture (`Vendor.upiQrUrl`, uploaded in setup or
 * Settings → Payments), folded under the QR we draw from the UPI ID. Ours stays
 * first: on the order page it carries the exact amount and bill ref. This one is
 * for when a UPI app refuses ours, so the buyer types the amount (`amountText`).
 *
 * Never on demo stores (callers pass nothing): their QR must read as a sample.
 * Server-renderable (native <details>, no client JS).
 */
export function StoreOwnUpiQr({
  url,
  payeeName,
  amountText,
  className,
}: {
  url: string;
  payeeName: string;
  /** "₹240.00" on the order page; omitted on the open-amount store QR. */
  amountText?: string;
  className?: string;
}) {
  return (
    <details className={cn("group overflow-hidden rounded-xl border border-dashed border-border text-left", className)}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm font-semibold text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary [&::-webkit-details-marker]:hidden">
        <QrCode className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <span className="flex-1">QR didn&apos;t work? Scan {payeeName}&apos;s own QR</span>
        <ChevronDown
          className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
          aria-hidden="true"
        />
      </summary>
      <div className="border-t border-border/50 px-3 py-4 text-center">
        <div className="mx-auto w-fit rounded-2xl bg-white p-3 shadow-md ring-1 ring-border/60">
          <Image
            src={url}
            alt={`${payeeName}'s own UPI QR code`}
            width={220}
            height={220}
            unoptimized
            loading="lazy"
            className="h-[220px] w-[220px] rounded-lg object-contain"
          />
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          {amountText ? `Scan it, then enter ${amountText} in your UPI app.` : "Scan it, then enter the amount in your UPI app."}
        </p>
      </div>
    </details>
  );
}
