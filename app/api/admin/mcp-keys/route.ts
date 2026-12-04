import { NextResponse } from "next/server";
import { z } from "zod";

import { adminRoute } from "@/lib/admin-api";
import { readJson } from "@/lib/internal-api";
import { logger } from "@/lib/logger";
import { tooManyRequests, writeRateLimit } from "@/lib/ratelimit";
import { API_KEY_NAME_MAX } from "@/lib/store-builder/api-keys";
import { createApiKey, listApiKeys, storeBuilderErrorResponse } from "@/lib/store-builder/api-keys-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z.object({ name: z.string().trim().min(1).max(API_KEY_NAME_MAX) }).strict();

/**
 * GET /api/admin/mcp-keys — platform SALES+. The caller's own store-builder API keys;
 * `?all=1` lists everyone's for ADMIN+ (ignored below ADMIN). Never returns hashes.
 */
export const GET = adminRoute<Record<string, never>>("SALES", "GET /api/admin/mcp-keys", async (req, { user }) => {
  const all = new URL(req.url).searchParams.get("all") === "1";
  const data = await listApiKeys(user, { all });
  return NextResponse.json({ data });
});

/**
 * POST /api/admin/mcp-keys — platform SALES+. Makes a key for the caller. The raw key is in
 * this response only (`data.key`); only its SHA-256 is stored.
 */
export const POST = adminRoute<Record<string, never>>("SALES", "POST /api/admin/mcp-keys", async (req, { user }) => {
  const limit = await writeRateLimit.check(`mcp-keys:${user.id}`);
  if (!limit.ok) return tooManyRequests(limit, "mcp-keys");
  const body = bodySchema.parse(await readJson(req));
  try {
    const { key, summary } = await createApiKey(user, body.name);
    logger.info({ route: "POST /api/admin/mcp-keys", userId: user.id, apiKeyId: summary.id }, "mcp api key created");
    return NextResponse.json({ data: { key, ...summary } }, { status: 201 });
  } catch (err) {
    const res = storeBuilderErrorResponse(err);
    if (res) return res;
    throw err;
  }
});
