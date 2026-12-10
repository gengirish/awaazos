/**
 * The store's QR card: a picture a seller (or a buyer) shares, posts or prints,
 * like an Instagram profile's QR. The store's colour, its logo and name, a QR of
 * the store link with the AwaazDo mic in the middle, the link written out, and
 * the AwaazDo wordmark. Drawn by GET /s/<slug>/qr-card
 * (app/s/[slug]/qr-card/qr-card.tsx), behind the store page's own gate.
 *
 * The QR always encodes the plain store link from the configured origin
 * (`appBaseUrl()`), never a channel tag: one picture is passed on everywhere.
 *
 * Pure and client-safe: the share sheet (components/storefront/StoreQrDialog.tsx)
 * reads the path and file name from here.
 */

export const QR_CARD_SIZE = { width: 1080, height: 1350 } as const;

export function storeQrCardPath(slug: string): string {
  return `/s/${encodeURIComponent(slug)}/qr-card`;
}

/** The saved or shared file's name, e.g. `sam-store-qr.png`. */
export function storeQrCardFileName(slug: string): string {
  return `${slug}-qr.png`;
}

/** The link as the card writes it under the QR: `awaazdo.store/s/<slug>`, no scheme. */
export function storeQrDisplayUrl(storeUrl: string): string {
  try {
    const u = new URL(storeUrl);
    return `${u.host}${u.pathname}`.replace(/\/$/, "");
  } catch {
    return storeUrl;
  }
}
