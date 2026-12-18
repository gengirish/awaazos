"use client";

import { ImageOff } from "lucide-react";
import Image from "next/image";
import { useState } from "react";

import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog";
import { formatINR } from "@/lib/currency";
import type { BoardOrderItem } from "@/lib/drops-board";
import { vocabularyForKind, type StoreKind } from "@/lib/store-vocabulary";
import { cn } from "@/lib/utils";

/**
 * One order line, opened from the order card: the product's photo, big, so the
 * seller packs the right piece when several products share a name
 * (lib/order-line-product.ts). Read-only; it changes nothing.
 */
export function OrderItemSheet({
  item,
  open,
  onOpenChange,
  storeKind,
}: {
  /** The line to show; kept after close so the sheet doesn't empty while it animates out. */
  item: BoardOrderItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeKind: StoreKind;
}) {
  return (
    <ResponsiveDialog open={open && item !== null} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent className="md:max-w-md">
        {/* Keyed so a different line starts on its own first photo. */}
        {item && <ItemDetails key={item.id} item={item} storeKind={storeKind} />}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

function ItemDetails({ item, storeKind }: { item: BoardOrderItem; storeKind: StoreKind }) {
  const vocab = vocabularyForKind(storeKind);
  const product = item.product ?? null;
  const photos = product?.photos ?? [];
  const [shown, setShown] = useState<string | null>(product?.photoUrl ?? null);

  return (
    <>
      <ResponsiveDialogHeader>
        <ResponsiveDialogTitle className="break-words">{item.name}</ResponsiveDialogTitle>
        <ResponsiveDialogDescription>
          {item.isGift ? (
            <>
              {item.qty} × free gift
            </>
          ) : (
            <>
              {item.qty} × {formatINR(item.priceInPaise)} = {formatINR(item.totalPaise)}
            </>
          )}
        </ResponsiveDialogDescription>
      </ResponsiveDialogHeader>
      <ResponsiveDialogBody className="pb-6">
        {shown ? (
          <div className="relative aspect-square w-full overflow-hidden rounded-lg border bg-muted">
            <Image
              src={shown}
              alt={`Photo of ${item.name}`}
              fill
              sizes="(min-width: 768px) 28rem, 100vw"
              className="object-contain"
              data-testid="order-item-photo"
            />
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
            {product?.emoji ? (
              <span className="text-4xl leading-none" aria-hidden>
                {product.emoji}
              </span>
            ) : (
              <ImageOff className="h-8 w-8" aria-hidden />
            )}
            <p>
              {product
                ? `No photo for this ${vocab.item} yet. Add one in your ${vocab.catalogue} so you can tell it apart on orders.`
                : `This ${vocab.item} is no longer in your ${vocab.catalogue}.`}
            </p>
          </div>
        )}

        {photos.length > 1 && (
          <ul className="mt-2 flex gap-2 overflow-x-auto pb-1" aria-label="More photos">
            {photos.map((url, i) => (
              <li key={url} className="shrink-0">
                <button
                  type="button"
                  onClick={() => setShown(url)}
                  aria-label={`Show photo ${i + 1} of ${photos.length}`}
                  aria-current={url === shown ? "true" : undefined}
                  className={cn(
                    "relative block h-14 w-14 overflow-hidden rounded-md border-2 bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                    url === shown ? "border-primary" : "border-transparent",
                  )}
                >
                  <Image src={url} alt="" fill sizes="56px" className="object-cover" />
                </button>
              </li>
            ))}
          </ul>
        )}

        <dl className="mt-4 space-y-2 text-sm">
          {product?.sizeLabel && (
            <div className="flex gap-2">
              <dt className="font-semibold">Size or colour:</dt>
              <dd className="font-semibold">{product.sizeLabel}</dd>
            </div>
          )}
          {product?.category && (
            <div className="flex gap-2">
              <dt className="text-muted-foreground">Category:</dt>
              <dd className="min-w-0 break-words">{product.category}</dd>
            </div>
          )}
          {product?.description && (
            <div>
              <dt className="sr-only">Description</dt>
              <dd className="whitespace-pre-wrap break-words text-muted-foreground">{product.description}</dd>
            </div>
          )}
        </dl>
        {product && (
          <p className="mt-4 text-xs text-muted-foreground">
            Photo and details as they are in your {vocab.catalogue} now.
          </p>
        )}
      </ResponsiveDialogBody>
    </>
  );
}
