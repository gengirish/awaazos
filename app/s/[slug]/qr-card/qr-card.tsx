import { ImageResponse } from "next/og";
import QRCode from "qrcode";

import {
  WORDMARK_DEVANAGARI_PATH,
  WORDMARK_LATIN_PATH,
  WORDMARK_VIEWBOX,
} from "@/lib/brand-wordmark-paths";
import { OG_COLORS as C, storeLogoDataUrl, truncate } from "@/lib/og-parts";
import { SHARE_CARD_CACHE_CONTROL } from "@/lib/share-card";
import { hslToHex, storeInitial, STORE_THEME_HSL } from "@/lib/store-app";
import { QR_CARD_SIZE, storeQrDisplayUrl } from "@/lib/store-qr-card";
import { storeTheme } from "@/lib/store-theme";

/**
 * Draws the store's QR card (rules in lib/store-qr-card.ts) with Satori.
 *
 * The QR uses error correction H (30%) so the AwaazDo mic tile over its centre
 * (under a quarter of its width) never stops it scanning. Its dark modules are
 * the store colour darkened, which keeps them well above the contrast a phone
 * camera needs on white.
 *
 * The wordmark is drawn from outlines (lib/brand-wordmark-paths.ts), so no
 * font is passed: every line uses Satori's default Latin font, as the link
 * preview does. A first letter it can't draw gives way to no avatar.
 */

const QR_PX = 560;
const MARK_PX = 128;

export type QrCardInput = {
  /** What buyers see (`displayStoreName`). */
  name: string;
  logoUrl: string | null;
  theme: string | null | undefined;
  /** The full store link the QR opens. */
  storeUrl: string;
};

/** The saffron mic tile (components/brand/BrandMark), for Satori. */
function MicTile({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32">
      <rect width="32" height="32" rx="7" fill={C.primary} />
      <g fill="none" stroke="#FFFFFF" strokeWidth="2.25" strokeLinecap="round">
        <rect x="12.75" y="7" width="6.5" height="11.5" rx="3.25" />
        <path d="M9.5 14.5a6.5 6.5 0 0 0 13 0" />
        <path d="M16 21v3.5" />
      </g>
    </svg>
  );
}

async function qrSvgDataUrl(text: string, dark: string): Promise<string> {
  const svg = await QRCode.toString(text, {
    type: "svg",
    width: QR_PX,
    margin: 0,
    errorCorrectionLevel: "H",
    color: { dark, light: "#FFFFFF" },
  });
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

export async function renderQrCard(input: QrCardInput): Promise<Response> {
  const [h, s, l] = STORE_THEME_HSL[storeTheme(input.theme)];
  const colour = hslToHex([h, s, l]);
  const deep = hslToHex([h, s, Math.max(l - 16, 16)]);
  const [qr, logo] = await Promise.all([qrSvgDataUrl(input.storeUrl, deep), storeLogoDataUrl(input.logoUrl)]);
  const initial = storeInitial(input.name);
  const drawInitial = /^[A-Z0-9]$/.test(initial);

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "72px 80px 64px",
          backgroundImage: `linear-gradient(160deg, ${colour} 0%, ${deep} 100%)`,
          color: C.ink,
          fontFamily: "sans-serif",
        }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            width: 840,
            background: C.surface,
            borderRadius: 56,
            padding: "48px 64px 44px",
            boxShadow: "0 24px 64px rgba(0,0,0,0.25)",
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", maxWidth: 712 }}>
            {logo ? (
              // eslint-disable-next-line @next/next/no-img-element -- Satori draws a plain <img>
              <img
                src={logo}
                alt=""
                width={104}
                height={104}
                style={{ width: 104, height: 104, borderRadius: 52, objectFit: "cover", marginBottom: 20 }}
              />
            ) : drawInitial ? (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: 104,
                  height: 104,
                  borderRadius: 52,
                  background: colour,
                  color: "#FFFFFF",
                  fontSize: 56,
                  fontWeight: 700,
                  marginBottom: 20,
                }}
              >
                {initial}
              </div>
            ) : null}
            {/* Two lines at most: 40 characters at this size. */}
            <div style={{ display: "flex", fontSize: 50, fontWeight: 700, lineHeight: 1.15, textAlign: "center", justifyContent: "center" }}>
              {truncate(input.name, 40)}
            </div>
          </div>

          <div
            style={{
              display: "flex",
              position: "relative",
              alignItems: "center",
              justifyContent: "center",
              width: QR_PX,
              height: QR_PX,
              marginTop: 36,
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- Satori draws a plain <img> */}
            <img src={qr} alt="" width={QR_PX} height={QR_PX} style={{ width: QR_PX, height: QR_PX }} />
            <div
              style={{
                display: "flex",
                position: "absolute",
                alignItems: "center",
                justifyContent: "center",
                width: MARK_PX,
                height: MARK_PX,
                borderRadius: 32,
                background: C.surface,
              }}
            >
              <MicTile size={MARK_PX - 24} />
            </div>
          </div>

          <div style={{ display: "flex", fontSize: 40, fontWeight: 700, marginTop: 36 }}>Scan to order</div>
          <div style={{ display: "flex", fontSize: 30, color: C.muted, marginTop: 10 }}>
            {truncate(storeQrDisplayUrl(input.storeUrl), 44)}
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            background: C.surface,
            borderRadius: 999,
            padding: "14px 32px 14px 16px",
          }}
        >
          <MicTile size={56} />
          <svg
            width={Math.round((WORDMARK_VIEWBOX.width * 46) / WORDMARK_VIEWBOX.height)}
            height={46}
            viewBox={WORDMARK_VIEWBOX.box}
            style={{ marginLeft: 16 }}
          >
            <path fill={C.ink} d={WORDMARK_LATIN_PATH} />
            <path fill={C.primary} d={WORDMARK_DEVANAGARI_PATH} />
          </svg>
        </div>
      </div>
    ),
    { ...QR_CARD_SIZE, headers: { "Cache-Control": SHARE_CARD_CACHE_CONTROL } },
  );
}
