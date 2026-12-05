/**
 * Shared plumbing for /api/admin/store-builder/** — the admin chat page's thin adapter over
 * lib/store-builder/service.ts. No store-builder rule lives here: these helpers only
 * authenticate (adminRoute, SALES+), cap the body, rate-limit writes and map errors.
 *
 * The caller is the signed-in platform user (apiKeyId null, channel "web_chat"): drafts are
 * theirs, quotas are per user, and the approval is theirs to give on /approve/<id>.
 * Never log draft contents, phones or image bytes.
 */
import { NextResponse } from "next/server";
import type { UserRole } from "@prisma/client";
import { z } from "zod";

import { adminRoute } from "@/lib/admin-api";
import { tooManyRequests, writeRateLimit } from "@/lib/ratelimit";
import { storeBuilderErrorResponse } from "@/lib/store-builder/api-keys-server";
import { MAX_IMAGES_PER_CALL } from "@/lib/store-builder/constants";
import { SCOPE_DEMO_STORE_CREATE, type Caller } from "@/lib/store-builder/types";

/** Who may use the chat page. */
export const STORE_BUILDER_CHAT_ROLE: UserRole = "SALES";

/**
 * Request cap, below Vercel's 4.5 MB function body limit. The page downscales photos to
 * ≤ 1600 px JPEG first, so six photos fit comfortably; anything bigger is refused with 413.
 */
export const CHAT_MAX_BODY_BYTES = 4_000_000;

export function webChatCaller(userId: string): Caller {
  return { userId, apiKeyId: null, scopes: [SCOPE_DEMO_STORE_CREATE], channel: "web_chat" };
}

/** One uploaded photo as the page sends it: base64 (no URLs from the browser). */
export const chatImageSchema = z
  .object({
    base64: z.string().min(1).max(6_000_000),
    mime_type: z.enum(["image/jpeg", "image/png", "image/webp"]).optional(),
  })
  .strict();

export const chatImagesSchema = z.array(chatImageSchema).min(1).max(MAX_IMAGES_PER_CALL);

export const draftIdParam = z.string().trim().min(1).max(64);

class BodyTooLarge extends Error {}

/** JSON body, refused above CHAT_MAX_BODY_BYTES (by header first, then by the bytes read). */
export async function readCappedJson(req: Request): Promise<unknown> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > CHAT_MAX_BODY_BYTES) throw new BodyTooLarge();
  const text = await req.text();
  if (text.length > CHAT_MAX_BODY_BYTES) throw new BodyTooLarge();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new z.ZodError([{ code: "custom", path: [], message: "Body must be JSON" }]);
  }
}

type Handler<P> = (req: Request, ctx: { params: P; caller: Caller; userId: string }) => Promise<Response>;

/**
 * adminRoute("SALES") + StoreBuilderError mapping + 413 for oversize bodies. With `write`,
 * also the per-user write limiter (the service adds its own model-call and daily limits).
 */
export function storeBuilderRoute<P>(name: string, opts: { write: boolean }, handler: Handler<P>) {
  return adminRoute<P>(STORE_BUILDER_CHAT_ROLE, name, async (req, { params, user }) => {
    if (opts.write) {
      const limit = await writeRateLimit.check(`store-builder-chat:${user.id}`);
      if (!limit.ok) return tooManyRequests(limit, "store-builder-chat");
    }
    try {
      return await handler(req, { params, caller: webChatCaller(user.id), userId: user.id });
    } catch (err) {
      if (err instanceof BodyTooLarge) {
        return NextResponse.json(
          {
            error: "payload_too_large",
            message: `That message is too big to send (limit ${Math.floor(CHAT_MAX_BODY_BYTES / 1_000_000)} MB). Send fewer photos at a time.`,
          },
          { status: 413 },
        );
      }
      const mapped = storeBuilderErrorResponse(err);
      if (mapped) return mapped;
      throw err;
    }
  });
}
