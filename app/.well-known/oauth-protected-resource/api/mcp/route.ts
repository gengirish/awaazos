/**
 * Protected-resource metadata (RFC 9728) for /api/mcp, the URL the 401 header names. Reads no
 * database; outside the middleware matcher, so the CDN caches it.
 */
import { corsPreflight, discoveryResponse } from "@/lib/store-builder/oauth/http";
import { protectedResourceMetadata } from "@/lib/store-builder/oauth/metadata";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(): Response {
  return discoveryResponse(protectedResourceMetadata());
}

export function OPTIONS(): Response {
  return corsPreflight();
}
