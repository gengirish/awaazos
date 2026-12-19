/**
 * Instant demo store, server side: description → model → checked plan → demo
 * store. Rules and checks: lib/try-store.ts. Adapters (they only authenticate,
 * limit and call `generateDemoStore`): `POST /api/try-store` (public) and
 * `POST /api/admin/demo-stores/generate` (outreach).
 *
 * - Written through the same path as every demo store: `createDemoStore` (isDemo,
 *   demo@upi, nothing sent, audit row), then `applyDemoFixture` (items, pictures,
 *   the open pre-order, the plan, slots). If the second step fails the store is
 *   deleted again, so a half store is never left live.
 * - Public stores: owned by the internal demo account like every demo store, lapse
 *   after TRY_STORE_TTL_DAYS (computed on read; the daily retention cron deletes
 *   them), keep their random-suffix link (a stranger never takes a seller's name as
 *   a link), and get a creator token whose SHA-256 is the only copy we keep.
 * - Outreach stores: no expiry and no token, like the admin form's; the link is
 *   made from the name when it's free (as the fixture script does).
 * - No timers. The per-day caps are a count of today's audit rows (stores) and an
 *   Upstash counter keyed by the IST date (model calls).
 */
import { createHash, randomBytes } from "node:crypto";

import { ANTHROPIC_PRIMARY_MODEL } from "@/lib/anthropic";
import { rupeesToPaise } from "@/lib/currency";
import { applyDemoFixture } from "@/lib/demo-fixture-server";
import { createDemoStore, deleteDemoStore, publicStoreUrl } from "@/lib/demo-store";
import { demoStoreCreateSchema, findForbiddenPaymentField, type DemoStoreCreateInput } from "@/lib/demo-store-schema";
import { getKv } from "@/lib/kv";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { StoreBuilderError } from "@/lib/store-builder/errors";
import { anthropicModelClient } from "@/lib/store-builder/model-client";
import type { ModelClient } from "@/lib/store-builder/types";
import {
  planFromModel,
  screenPrompt,
  TRY_ACTOR,
  TRY_REF_PREFIX,
  TRY_SYSTEM_PROMPT,
  TryStoreRefusal,
  tryTool,
  tryUserMessage,
  type TryCategory,
  type TryPlan,
} from "@/lib/try-store";

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 330 * 60 * 1000;
/** Well under the store builder's 45 s: the page promises a store within a minute, retry included. */
const MODEL_TIMEOUT_MS = 25_000;
const MODEL_MAX_TOKENS = 2_000;
/** One more model call when the first answer fails the checks (not when the model is down). */
const MAX_ATTEMPTS = 2;

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

export const tryStoreEnabled = () => process.env.TRY_STORE_ENABLED?.trim() === "1";
export const tryStoreTtlDays = () => intEnv("TRY_STORE_TTL_DAYS", 7, 1, 30);
export const tryStoreDailyCap = () => intEnv("TRY_STORE_DAILY_CAP", 200, 1, 5_000);
export const tryStoreDailyModelCalls = () => intEnv("TRY_STORE_DAILY_MODEL_CALLS", 400, 1, 10_000);
export const tryStoreModel = () => process.env.TRY_STORE_MODEL?.trim() || ANTHROPIC_PRIMARY_MODEL;

/** The cookie value is the token itself; this is what the database keeps. */
export function hashCreatorToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export type GenerateSource =
  | { kind: "public" }
  | { kind: "admin"; actor: string; externalRef?: string; contactName?: string };

export type GenerateResult = {
  slug: string;
  publicUrl: string;
  storeName: string;
  externalRef: string;
  /** Public stores only. */
  expiresAt: Date | null;
  /** Public stores only: goes to the visitor's cookie, never stored or logged. */
  creatorToken: string | null;
};

type Deps = { model?: ModelClient; now?: Date };

/**
 * One store from one description. Throws `TryStoreRefusal` (too vague, refused,
 * busy, generation failed) or `DemoStoreError` (daily cap, outreach ref taken).
 */
export async function generateDemoStore(
  input: { category: TryCategory; prompt: string },
  source: GenerateSource,
  deps: Deps = {},
): Promise<GenerateResult> {
  const started = Date.now();
  const now = deps.now ?? new Date();
  const stripped = screenPrompt(input.prompt);

  if (source.kind === "admin" && source.externalRef) {
    const taken = await prisma.vendor.findUnique({ where: { demoExternalRef: source.externalRef }, select: { id: true } });
    if (taken) throw new TryStoreRefusal("ref_taken", "admin_ref_exists");
  }

  const { plan, attempts } = await planWithRetry(input.category, stripped, input.prompt, source, deps.model ?? anthropicModelClient({ timeoutMs: MODEL_TIMEOUT_MS }), now);

  const externalRef =
    source.kind === "admin"
      ? (source.externalRef ?? `gen-${randomBytes(6).toString("hex")}`)
      : `${TRY_REF_PREFIX}${randomBytes(9).toString("hex")}`;
  const createInput = toCreateInput(plan, externalRef, source.kind === "admin" ? source.contactName : undefined);

  const expiresAt = source.kind === "public" ? new Date(now.getTime() + tryStoreTtlDays() * DAY_MS) : null;
  const summary = await createDemoStore(createInput, source.kind === "public" ? TRY_ACTOR : source.actor, {
    now,
    ...(expiresAt ? { demoExpiresAt: expiresAt, dailyCap: tryStoreDailyCap() } : {}),
  });
  if (!summary.created) throw new TryStoreRefusal("ref_taken", "create_race");

  const actor = source.kind === "public" ? TRY_ACTOR : source.actor;
  let slug = summary.slug;
  let creatorToken: string | null = null;
  try {
    // A public store keeps its random-suffix link; an outreach store takes its name's link when free.
    const fixture = source.kind === "public" ? { ...plan.fixture, slug: summary.slug } : plan.fixture;
    ({ slug } = await applyDemoFixture(prisma, summary.store_id, fixture, now, { samplePrices: true }));
    if (source.kind === "public") {
      creatorToken = randomBytes(32).toString("base64url");
      await prisma.selfServeDemo.create({
        data: { vendorId: summary.store_id, creatorTokenHash: hashCreatorToken(creatorToken), category: input.category },
      });
    }
  } catch (err) {
    logger.error({ event: "try_store_write_failed", error: err instanceof Error ? err.message : "unknown" });
    await deleteDemoStore(externalRef, actor).catch(() => undefined);
    throw new TryStoreRefusal("generation_failed", "write_failed");
  }

  logger.info({
    event: "try_store_generated",
    source: source.kind,
    template: plan.template,
    items: plan.fixture.everyday.length,
    preorderItems: plan.fixture.drop.items.length,
    attempts,
    ms: Date.now() - started,
  });
  return { slug, publicUrl: publicStoreUrl(slug), storeName: plan.fixture.name, externalRef, expiresAt, creatorToken };
}

async function planWithRetry(
  category: TryCategory,
  stripped: string,
  original: string,
  source: GenerateSource,
  model: ModelClient,
  now: Date,
): Promise<{ plan: TryPlan; attempts: number }> {
  let last: TryStoreRefusal | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (source.kind === "public") await takeModelCall(now);
    let raw: unknown;
    try {
      raw = await model.callTool({
        system: TRY_SYSTEM_PROMPT,
        content: [{ type: "text", text: tryUserMessage(category, stripped) }],
        tool: tryTool(category),
        model: tryStoreModel(),
        maxTokens: MODEL_MAX_TOKENS,
      });
    } catch (err) {
      // The model is down or refused the input: a second call won't help.
      throw new TryStoreRefusal("generation_failed", err instanceof StoreBuilderError ? err.code : "model_error");
    }
    try {
      return { plan: planFromModel(raw, { category, prompt: original, now }), attempts: attempt };
    } catch (err) {
      if (!(err instanceof TryStoreRefusal) || err.code !== "generation_failed") throw err;
      last = err;
    }
  }
  throw last ?? new TryStoreRefusal("generation_failed", "no_attempt");
}

/**
 * Counts one model call against today's (IST) budget across all visitors. Over it →
 * "busy". Without Upstash it allows the call: the store cap (audit rows) still holds.
 */
async function takeModelCall(now: Date): Promise<void> {
  const kv = getKv();
  if (!kv) return;
  const day = new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
  const key = `try:model:${day}`;
  let count: number;
  try {
    count = await kv.incr(key);
    if (count === 1) await kv.expire(key, 2 * 24 * 60 * 60);
  } catch {
    return;
  }
  if (count > tryStoreDailyModelCalls()) throw new TryStoreRefusal("busy", "daily_model_calls");
}

/** The plan → the internal create body, through the same schema the API checks. */
function toCreateInput(plan: TryPlan, externalRef: string, contactName: string | undefined): DemoStoreCreateInput {
  const f = plan.fixture;
  const raw = {
    external_ref: externalRef,
    ...(contactName ? { contact_name: contactName } : {}),
    profile: {
      name: f.name,
      category: plan.demoCategory,
      ...(f.city ? { area: f.city } : {}),
      tagline: f.tagline,
      theme: f.theme,
      languages: ["en"],
      fulfilment: f.fulfilment.toLowerCase(),
      delivery_fee_paise: f.deliveryFeePaise,
    },
    items: f.everyday.map((i) => ({
      name: i.name,
      price_paise: rupeesToPaise(i.rupees),
      // Suggested by the model, never the visitor's: shown as "Sample price" until they edit it.
      sample_price: true,
      category: i.category,
      ...(i.description ? { description: i.description } : {}),
    })),
    sample_orders: [],
  };
  // planFromModel already dropped anything contactable; this is the same last check the API makes.
  if (findForbiddenPaymentField(raw)) throw new TryStoreRefusal("generation_failed", "payment_field");
  const parsed = demoStoreCreateSchema.safeParse(raw);
  if (!parsed.success) throw new TryStoreRefusal("generation_failed", "create_schema");
  return parsed.data;
}
