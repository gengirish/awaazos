/**
 * Protected-resource metadata (RFC 9728), root form: clients that don't use the path-suffixed URL
 * from the /api/mcp 401 header fall back to this one. Same document. Reads no database; outside
 * the middleware matcher, so no cookie stops the CDN caching it.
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
