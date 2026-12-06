/**
 * Authorization-server metadata (RFC 8414) for the store-builder MCP OAuth server
 * (lib/store-builder/oauth/). Reads no database; outside the middleware matcher, so the CDN caches it.
 */
import { corsPreflight, discoveryResponse } from "@/lib/store-builder/oauth/http";
import { authorizationServerMetadata } from "@/lib/store-builder/oauth/metadata";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(): Response {
  return discoveryResponse(authorizationServerMetadata());
}

export function OPTIONS(): Response {
  return corsPreflight();
}
