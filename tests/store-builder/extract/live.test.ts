import fs from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

// lib/env validates boot secrets at import time; read keys lazily from process.env instead
// (same trick as tests/golden/parse-menu/live.test.ts).
vi.mock("@/lib/env", () => ({
  requireEnv: (key: string): string => {
    const value = process.env[key];
    if (!value) throw new Error(`Required environment variable ${key} is not configured`);
    return value;
  },
  env: new Proxy({} as Record<string, string | undefined>, { get: (_t, key: string) => process.env[key] }),
}));

import { extractStoreDetails } from "@/lib/store-builder/extract";
import { ingestImages } from "@/lib/store-builder/image";
import { anthropicModelClient, storeBuilderModel } from "@/lib/store-builder/model-client";

/**
 * LIVE store-builder extraction — real vision-model calls, costs money (6 calls).
 *
 *   STORE_BUILDER_LIVE=1 npx vitest run tests/store-builder/extract/live.test.ts
 *   (needs ANTHROPIC_API_KEY; model = STORE_BUILDER_EXTRACT_MODEL ?? ANTHROPIC_FALLBACK_MODEL)
 *
 * Each synthetic image (tests/store-builder/images/, ground truth in its README.md) goes
 * through ingest → extract alone. Results are written to .last-run/<image>.json (gitignored)
 * for the by-eye check. Assertions only cover the two images that must yield nothing.
 */
const LIVE = process.env.STORE_BUILDER_LIVE === "1";
const IMAGES = path.resolve(__dirname, "../images");
const RUN_DIR = path.resolve(__dirname, ".last-run");

const FILES = [
  "01-profile-screenshot.png",
  "02-menu-photo.jpg",
  "03-product-photo.jpg",
  "04-visiting-card.jpg",
  "05-blurry.jpg",
  "06-no-business.jpg",
] as const;
const MUST_BE_EMPTY = new Set<string>(["05-blurry.jpg", "06-no-business.jpg"]);

describe.skipIf(!LIVE)("store-builder extraction: LIVE", () => {
  const client = anthropicModelClient();

  for (const file of FILES) {
    it(file, { timeout: 120_000 }, async () => {
      const bytes = new Uint8Array(fs.readFileSync(path.join(IMAGES, file)));
      const images = await ingestImages([{ kind: "bytes", bytes }]);
      const t0 = Date.now();
      const extraction = await extractStoreDetails({ images }, client);
      const latencyMs = Date.now() - t0;
      fs.mkdirSync(RUN_DIR, { recursive: true });
      fs.writeFileSync(
        path.join(RUN_DIR, `${file}.json`),
        JSON.stringify({ file, model: storeBuilderModel(), latencyMs, extraction }, null, 2),
      );
      if (MUST_BE_EMPTY.has(file)) {
        expect(extraction.items.filter((i) => i.pricePaise.value !== null)).toEqual([]);
        expect(extraction.notes.length).toBeGreaterThan(0);
      }
    });
  }
});
