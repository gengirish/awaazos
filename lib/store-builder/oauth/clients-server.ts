/**
 * OAuth clients: Dynamic Client Registration (RFC 7591) and lookup. Public clients only: no
 * secret is ever issued and `token_endpoint_auth_method` is always "none". A redirect URI must be
 * https on an allowlisted host (MCP_OAUTH_REDIRECT_HOSTS, default claude.ai and chatgpt.com) or
 * loopback; open registration with any redirect would let anyone register a look-alike "Claude".
 *
 * CIMD clients (client id = a metadata URL) are fetched and stored by cimd-server.ts.
 */
import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { CLIENT_ID_MAX, CLIENT_NAME_MAX, MAX_REDIRECT_URIS, REDIRECT_URI_MAX } from "@/lib/store-builder/oauth/config";
import { CLIENT_ID_PREFIX, generateSecret } from "@/lib/store-builder/oauth/crypto";
import { redirectUriAllowed } from "@/lib/store-builder/oauth/uris";

export type OAuthClientRecord = { id: string; clientId: string; name: string; redirectUris: string[] };

export class OAuthRegistrationError extends Error {
  constructor(
    readonly error: "invalid_redirect_uri" | "invalid_client_metadata",
    readonly description: string,
  ) {
    super(description);
    this.name = "OAuthRegistrationError";
  }
}

const optionalUrl = z.string().max(REDIRECT_URI_MAX).url().optional();

const RegistrationSchema = z.object({
  redirect_uris: z.array(z.string()).min(1).max(MAX_REDIRECT_URIS),
  client_name: z.string().optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
  token_endpoint_auth_method: z.string().optional(),
  client_uri: optionalUrl,
  logo_uri: optionalUrl,
});

const GRANTS = new Set(["authorization_code", "refresh_token"]);

/** Validates and stores a DCR request. Returns the RFC 7591 response body. */
export async function registerClient(body: unknown, now: Date = new Date()) {
  const parsed = RegistrationSchema.safeParse(body);
  if (!parsed.success) {
    throw new OAuthRegistrationError(
      "invalid_client_metadata",
      `Send JSON with redirect_uris (1 to ${MAX_REDIRECT_URIS}) and optional client_name, grant_types, response_types.`,
    );
  }
  const m = parsed.data;
  const bad = m.redirect_uris.find((u) => !redirectUriAllowed(u));
  if (bad !== undefined) {
    throw new OAuthRegistrationError(
      "invalid_redirect_uri",
      "Redirect URIs must be https on an approved host (claude.ai, chatgpt.com) or http on localhost / 127.0.0.1.",
    );
  }
  const grants = m.grant_types ?? ["authorization_code", "refresh_token"];
  if (!grants.includes("authorization_code") || grants.some((g) => !GRANTS.has(g))) {
    throw new OAuthRegistrationError("invalid_client_metadata", "grant_types may be authorization_code and refresh_token only.");
  }
  if (m.response_types && (m.response_types.length !== 1 || m.response_types[0] !== "code")) {
    throw new OAuthRegistrationError("invalid_client_metadata", 'response_types must be ["code"].');
  }

  // eslint-disable-next-line no-control-regex
  const name = (m.client_name ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, CLIENT_NAME_MAX) || "MCP client";
  const redirectUris = [...new Set(m.redirect_uris)];
  const clientId = generateSecret(CLIENT_ID_PREFIX);
  await prisma.oAuthClient.create({
    data: {
      clientId,
      registration: "DCR",
      name,
      redirectUris,
      clientUri: m.client_uri ?? null,
      logoUri: m.logo_uri ?? null,
      createdAt: now,
    },
    select: { id: true },
  });

  return {
    client_id: clientId,
    client_id_issued_at: Math.floor(now.getTime() / 1000),
    client_name: name,
    redirect_uris: redirectUris,
    grant_types: grants.includes("refresh_token") ? grants : [...grants, "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

export async function findClient(clientId: string | null | undefined): Promise<OAuthClientRecord | null> {
  if (!clientId || clientId.length > CLIENT_ID_MAX) return null;
  return prisma.oAuthClient.findUnique({
    where: { clientId },
    select: { id: true, clientId: true, name: true, redirectUris: true },
  });
}
