import { NextResponse } from "next/server";

import { adminRoute } from "@/lib/admin-api";
import { logger } from "@/lib/logger";
import { revokeApiKey, storeBuilderErrorResponse } from "@/lib/store-builder/api-keys-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * DELETE /api/admin/mcp-keys/[id] — revokes a store-builder API key. Own keys for SALES,
 * anyone's for ADMIN+; anything else is 404. Idempotent.
 */
export const DELETE = adminRoute<{ id: string }>("SALES", "DELETE /api/admin/mcp-keys/[id]", async (_req, { params, user }) => {
  try {
    await revokeApiKey(user, params.id);
  } catch (err) {
    const res = storeBuilderErrorResponse(err);
    if (res) return res;
    throw err;
  }
  logger.info({ route: "DELETE /api/admin/mcp-keys/[id]", userId: user.id, apiKeyId: params.id }, "mcp api key revoked");
  return NextResponse.json({ success: true });
});
