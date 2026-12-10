/**
 * CIMD: fetch a client's metadata document and keep it as an OAuthClient row (registration CIMD,
 * clientId = the URL). Server only. Rules in cimd.ts; plan in docs/STORE_BUILDER_MCP_OAUTH_PLAN.md.
 *
 * Fetched only from /oauth/authorize and its consent action, never on the token path (codes and
 * refresh tokens are checked against the stored row), and only when the cached copy has expired,
 * so ChatGPT's document is read about once an hour at most while people are connecting.
 *
 * The fetch (draft §6, §10.7): allowlisted https host on port 443; every resolved address public,
 * checked again inside the socket's own DNS lookup (image-fetch.ts `safeLookup`, so a rebinding
 * answer is refused); no redirects followed; 200 only; 5 s; 5 KB; no cookies or user data sent.
 * A failed fetch or an invalid document is never cached: the next request tries again.
 */
import https from "node:https";

import { prisma } from "@/lib/prisma";
import { defaultResolve, type HttpGetFn, type HttpResponseLike, type ResolveFn, isBlockedAddress, safeLookup } from "@/lib/store-builder/image-fetch";
import { cimdCacheLifetimeMs, cimdFetchUrl, isUrlClientId, validateCimdDocument } from "@/lib/store-builder/oauth/cimd";
import { findClient, type OAuthClientRecord } from "@/lib/store-builder/oauth/clients-server";
import { CIMD_FETCH_TIMEOUT_MS, CIMD_MAX_BYTES } from "@/lib/store-builder/oauth/config";
import { logOAuth } from "@/lib/store-builder/oauth/http";

export type CimdFetchResult =
  | { ok: true; doc: unknown; cacheControl: string | undefined }
  | { ok: false; reason: string };

export type CimdDeps = { resolve?: ResolveFn; httpGet?: HttpGetFn; timeoutMs?: number };

const defaultHttpGet: HttpGetFn = (url, lookup, signal) =>
  new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        lookup,
        signal,
        agent: false,
        headers: { accept: "application/json", "accept-encoding": "identity", "user-agent": "awaazdo-oauth-cimd/1.0" },
      },
      (res) => {
        const headers: Record<string, string | undefined> = {};
        for (const [k, v] of Object.entries(res.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
        resolve({ status: res.statusCode ?? 0, headers, body: res, abort: () => res.destroy() });
      },
    );
    req.on("error", reject);
  });

/** GET one metadata document. Never throws; `reason` is for our log only. */
export async function fetchCimdDocument(url: URL, deps: CimdDeps = {}): Promise<CimdFetchResult> {
  const resolve = deps.resolve ?? defaultResolve;
  const httpGet = deps.httpGet ?? defaultHttpGet;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? CIMD_FETCH_TIMEOUT_MS);
  let res: HttpResponseLike | undefined;
  try {
    let addrs: { address: string }[];
    try {
      addrs = await resolve(url.hostname);
    } catch {
      return { ok: false, reason: "dns" };
    }
    if (addrs.length === 0 || addrs.some((a) => isBlockedAddress(a.address))) return { ok: false, reason: "blocked address" };

    try {
      res = await httpGet(url, safeLookup(resolve), controller.signal);
    } catch (e) {
      if (controller.signal.aborted) return { ok: false, reason: "timeout" };
      return { ok: false, reason: (e as NodeJS.ErrnoException)?.code === "EBLOCKED" ? "blocked address" : "network" };
    }
    if (res.status !== 200) return { ok: false, reason: `http ${res.status}` }; // a 3xx is not followed (draft §6)
    const declared = Number(res.headers["content-length"] ?? "");
    if (Number.isFinite(declared) && declared > CIMD_MAX_BYTES) return { ok: false, reason: "too large" };

    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for await (const chunk of res.body) {
        total += chunk.length;
        if (total > CIMD_MAX_BYTES) return { ok: false, reason: "too large" };
        chunks.push(chunk);
      }
    } catch {
      return { ok: false, reason: controller.signal.aborted ? "timeout" : "network" };
    }
    try {
      return { ok: true, doc: JSON.parse(Buffer.concat(chunks).toString("utf8")), cacheControl: res.headers["cache-control"] };
    } catch {
      return { ok: false, reason: "not json" };
    }
  } finally {
    clearTimeout(timer);
    res?.abort();
  }
}

export type ResolvedClient =
  | { kind: "ok"; client: OAuthClientRecord }
  | { kind: "unknown" }
  /** A CIMD client whose document can't be fetched or isn't acceptable right now. */
  | { kind: "unavailable" };

/**
 * The client an authorization request names: a DCR client from the table, or a CIMD client from
 * its cached row, fetched again when that has expired.
 */
export async function resolveClient(
  clientId: string | null | undefined,
  opts: { now?: Date; deps?: CimdDeps } = {},
): Promise<ResolvedClient> {
  if (!clientId) return { kind: "unknown" };
  if (!isUrlClientId(clientId)) {
    const client = await findClient(clientId);
    return client ? { kind: "ok", client } : { kind: "unknown" };
  }

  const url = cimdFetchUrl(clientId);
  if (!url) return { kind: "unknown" };
  const now = opts.now ?? new Date();

  const cached = await prisma.oAuthClient.findUnique({
    where: { clientId },
    select: { id: true, clientId: true, name: true, redirectUris: true, registration: true, metadataExpiresAt: true },
  });
  // A DCR row can't hold a URL id (those are awzc_…); refuse rather than mix the two if one ever did.
  if (cached && cached.registration !== "CIMD") return { kind: "unknown" };
  if (cached?.metadataExpiresAt && cached.metadataExpiresAt > now) {
    return { kind: "ok", client: { id: cached.id, clientId: cached.clientId, name: cached.name, redirectUris: cached.redirectUris } };
  }

  const fetched = await fetchCimdDocument(url, opts.deps);
  if (!fetched.ok) {
    logOAuth("oauth_cimd_fetch_failed", { clientId, reason: fetched.reason });
    return { kind: "unavailable" };
  }
  const checked = validateCimdDocument(fetched.doc, clientId);
  if (!checked.ok) {
    logOAuth("oauth_cimd_rejected", { clientId, reason: checked.reason });
    return { kind: "unavailable" };
  }

  const expiresAt = new Date(now.getTime() + cimdCacheLifetimeMs(fetched.cacheControl));
  const data = { name: checked.client.name, redirectUris: checked.client.redirectUris, clientUri: checked.client.clientUri, metadataExpiresAt: expiresAt };
  const row = await prisma.oAuthClient.upsert({
    where: { clientId },
    create: { clientId, registration: "CIMD", createdAt: now, ...data },
    update: data,
    select: { id: true, clientId: true, name: true, redirectUris: true },
  });
  logOAuth("oauth_cimd_fetched", { clientId });
  return { kind: "ok", client: row };
}
