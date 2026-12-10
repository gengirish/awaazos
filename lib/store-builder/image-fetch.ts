/**
 * SSRF-safe download of ONE image from an https URL. Server only.
 *
 *  - https only, port 443 only, no user:password@ in the URL.
 *  - The host is resolved and EVERY address must be public: loopback, private, link-local,
 *    CGNAT, metadata (169.254.169.254, fd00:ec2::254), multicast, reserved and documentation
 *    ranges are refused, IPv4 and IPv6 (IPv4-mapped / NAT64 / 6to4 addresses are checked by
 *    their embedded IPv4). The same check runs again inside the socket's own DNS lookup, so a
 *    rebinding DNS answer between the check and the connect is refused too.
 *  - Redirects are followed by hand, at most 3, each hop re-checked from scratch.
 *  - 8 s for the whole thing; Content-Length and the streamed byte count are capped at
 *    IMAGE_MAX_BYTES; an HTML (or any non-image) Content-Type is refused before the body is read.
 *  - Social pages (instagram.com, facebook.com, …) are refused outright: they are login-walled
 *    HTML, never an image. Their CDNs (cdninstagram.com, fbcdn.net) serve plain images and pass.
 *  - The caller then checks the bytes are an image by magic bytes.
 *
 * Errors are ImageFetchError with a message that is safe to show the agent (no response body,
 * no resolved addresses). Nothing is logged.
 */
import { lookup as dnsLookup } from "node:dns";
import https from "node:https";
import net from "node:net";
import type { LookupFunction } from "node:net";

import { IMAGE_MAX_BYTES } from "@/lib/store-builder/constants";

export class ImageFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageFetchError";
  }
}

export const IMAGE_FETCH_TIMEOUT_MS = 8_000;
export const IMAGE_FETCH_MAX_REDIRECTS = 3;

/** All addresses for a host, as `dns.lookup(host, { all: true })` returns them. */
export type ResolveFn = (host: string) => Promise<{ address: string; family: number }[]>;

export type HttpResponseLike = {
  status: number;
  headers: Record<string, string | undefined>;
  body: AsyncIterable<Uint8Array>;
  /** Stop the download (release the socket). */
  abort: () => void;
};

/** One GET without following redirects. `lookup` must be used for the socket's DNS. */
export type HttpGetFn = (url: URL, lookup: LookupFunction, signal: AbortSignal) => Promise<HttpResponseLike>;

export type ImageFetchDeps = { resolve?: ResolveFn; httpGet?: HttpGetFn; timeoutMs?: number };

// ─── Address checks ─────────────────────────────────────────────────

const blocked = new net.BlockList();
for (const [net4, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(net4, prefix, "ipv4");
}
for (const [net6, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["100::", 64],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const) {
  blocked.addSubnet(net6, prefix, "ipv6");
}

/** Expand an IPv6 literal to 8 groups (numbers); null when it does not parse. */
function ipv6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  // Trailing dotted IPv4 ("::ffff:10.0.0.1") → two hex groups.
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    const o = v4[1]!.split(".").map(Number);
    if (o.some((x) => x > 255)) return null;
    s = s.slice(0, -v4[1]!.length) + `${((o[0]! << 8) | o[1]!).toString(16)}:${((o[2]! << 8) | o[3]!).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

function v4FromGroups(hi: number, lo: number): string {
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
}

/** true for any address an outbound fetch must never reach. Unparseable → true. */
export function isBlockedAddress(ip: string): boolean {
  const family = net.isIP(ip.split("%")[0]!);
  if (family === 4) return blocked.check(ip, "ipv4");
  if (family !== 6) return true;
  const g = ipv6Groups(ip);
  if (!g) return true;
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && (g[5] === 0xffff || g[5] === 0)) {
    if (g[5] === 0 && g[6] === 0) return true; // :: and ::1 and friends
    return isBlockedAddress(v4FromGroups(g[6]!, g[7]!));
  }
  // NAT64 64:ff9b::/96
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    return isBlockedAddress(v4FromGroups(g[6]!, g[7]!));
  }
  // 6to4 2002:a.b.c.d::/48
  if (g[0] === 0x2002) return isBlockedAddress(v4FromGroups(g[1]!, g[2]!));
  const canonical = g.map((x) => x.toString(16)).join(":");
  return blocked.check(canonical, "ipv6");
}

// ─── URL checks ─────────────────────────────────────────────────────

/** Login-walled social pages: their HTML is never an image. CDNs are other domains and pass. */
const REFUSED_SITES = ["instagram.com", "facebook.com", "fb.com", "threads.net", "whatsapp.com", "wa.me", "linkedin.com", "x.com", "twitter.com"];

function hostMatches(host: string, site: string): boolean {
  return host === site || host.endsWith(`.${site}`);
}

/** Static checks on one hop's URL. Throws ImageFetchError. */
export function checkImageUrl(raw: string | URL): URL {
  let url: URL;
  try {
    url = typeof raw === "string" ? new URL(raw.trim()) : raw;
  } catch {
    throw new ImageFetchError("is not a valid URL. Send a direct https link to the image file, or the image as base64.");
  }
  if (url.protocol !== "https:") throw new ImageFetchError("must be an https:// link. Send a direct https link to the image file, or the image as base64.");
  if (url.username || url.password) throw new ImageFetchError("must not contain a username or password. Remove the credentials from the link.");
  if (url.port && url.port !== "443") throw new ImageFetchError("must use the standard https port. Send the image as base64 instead.");
  const host = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  if (!host) throw new ImageFetchError("has no host.");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || (!host.includes(".") && !host.includes(":"))) {
    throw new ImageFetchError("points at a private or internal host. Send a public image link or the image as base64.");
  }
  if (REFUSED_SITES.some((s) => hostMatches(host, s))) {
    throw new ImageFetchError("is a social-media page, not an image file (those pages need a login and are never fetched). Take a screenshot and send it as base64.");
  }
  if (net.isIP(host) && isBlockedAddress(host)) {
    throw new ImageFetchError("points at a private or internal address. Send a public image link or the image as base64.");
  }
  return url;
}

// ─── Fetch ──────────────────────────────────────────────────────────

export const defaultResolve: ResolveFn = (host) =>
  new Promise((resolve, reject) => {
    dnsLookup(host, { all: true, verbatim: true }, (err, addresses) => (err ? reject(err) : resolve(addresses)));
  });

/** A socket lookup that refuses blocked addresses (DNS-rebinding guard at connect time). */
export function safeLookup(resolve: ResolveFn): LookupFunction {
  return ((hostname: string, options: { all?: boolean } | number | undefined, callback: (...args: unknown[]) => void) => {
    const cb = typeof options === "function" ? (options as typeof callback) : callback;
    const wantAll = typeof options === "object" && options !== null && options.all === true;
    resolve(hostname).then(
      (addrs) => {
        if (addrs.length === 0 || addrs.some((a) => isBlockedAddress(a.address))) {
          const e = new Error("blocked address") as NodeJS.ErrnoException;
          e.code = "EBLOCKED";
          cb(e);
          return;
        }
        if (wantAll) cb(null, addrs);
        else cb(null, addrs[0]!.address, addrs[0]!.family);
      },
      (err: unknown) => cb(err),
    );
  }) as unknown as LookupFunction;
}

const defaultHttpGet: HttpGetFn = (url, lookup, signal) =>
  new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        lookup,
        signal,
        agent: false,
        headers: {
          accept: "image/jpeg,image/png,image/webp;q=0.9,*/*;q=0.1",
          "accept-encoding": "identity",
          "user-agent": "store-builder-image-fetch/1.0",
        },
      },
      (res) => {
        const headers: Record<string, string | undefined> = {};
        for (const [k, v] of Object.entries(res.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
        resolve({ status: res.statusCode ?? 0, headers, body: res, abort: () => res.destroy() });
      },
    );
    req.on("error", reject);
  });

async function assertHostIsPublic(url: URL, resolve: ResolveFn): Promise<void> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host)) return; // literal already checked in checkImageUrl
  let addrs: { address: string }[];
  try {
    addrs = await resolve(host);
  } catch {
    throw new ImageFetchError("could not be reached (the host name does not resolve). Check the link or send the image as base64.");
  }
  if (addrs.length === 0 || addrs.some((a) => isBlockedAddress(a.address))) {
    throw new ImageFetchError("points at a private or internal address. Send a public image link or the image as base64.");
  }
}

const IMAGE_CONTENT_TYPE = /^(image\/|application\/octet-stream|binary\/octet-stream)/i;

/** Download one image's bytes, following at most 3 redirects. Throws ImageFetchError. */
export async function fetchImageUrl(rawUrl: string, deps: ImageFetchDeps = {}): Promise<Uint8Array> {
  const resolve = deps.resolve ?? defaultResolve;
  const httpGet = deps.httpGet ?? defaultHttpGet;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? IMAGE_FETCH_TIMEOUT_MS);
  const lookup = safeLookup(resolve);
  try {
    let url = checkImageUrl(rawUrl);
    for (let hop = 0; ; hop++) {
      await assertHostIsPublic(url, resolve);
      let res: HttpResponseLike;
      try {
        res = await httpGet(url, lookup, controller.signal);
      } catch (e) {
        if (controller.signal.aborted) throw new ImageFetchError(`took longer than ${Math.round((deps.timeoutMs ?? IMAGE_FETCH_TIMEOUT_MS) / 1000)} s to download. Send the image as base64 instead.`);
        if ((e as NodeJS.ErrnoException)?.code === "EBLOCKED") {
          throw new ImageFetchError("points at a private or internal address. Send a public image link or the image as base64.");
        }
        throw new ImageFetchError("could not be downloaded. Check the link or send the image as base64.");
      }
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        res.abort();
        const location = res.headers["location"];
        if (!location) throw new ImageFetchError("redirected without a destination. Send a direct link to the image file.");
        if (hop >= IMAGE_FETCH_MAX_REDIRECTS) throw new ImageFetchError(`redirected more than ${IMAGE_FETCH_MAX_REDIRECTS} times. Send a direct link to the image file.`);
        let next: URL;
        try {
          next = new URL(location, url);
        } catch {
          throw new ImageFetchError("redirected to an invalid address. Send a direct link to the image file.");
        }
        url = checkImageUrl(next);
        continue;
      }
      if (res.status !== 200) {
        res.abort();
        throw new ImageFetchError(`answered HTTP ${res.status}, not an image. Send a direct, public link to the image file, or the image as base64.`);
      }
      const type = res.headers["content-type"] ?? "";
      if (type && !IMAGE_CONTENT_TYPE.test(type)) {
        res.abort();
        throw new ImageFetchError("is a web page, not an image file. Send a direct link to the image (or a screenshot as base64).");
      }
      const declared = Number(res.headers["content-length"] ?? "");
      if (Number.isFinite(declared) && declared > IMAGE_MAX_BYTES) {
        res.abort();
        throw new ImageFetchError(`is larger than ${Math.round(IMAGE_MAX_BYTES / (1024 * 1024))} MB. Send a smaller image.`);
      }
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        for await (const chunk of res.body) {
          total += chunk.length;
          if (total > IMAGE_MAX_BYTES) {
            res.abort();
            throw new ImageFetchError(`is larger than ${Math.round(IMAGE_MAX_BYTES / (1024 * 1024))} MB. Send a smaller image.`);
          }
          chunks.push(chunk);
        }
      } catch (e) {
        if (e instanceof ImageFetchError) throw e;
        if (controller.signal.aborted) throw new ImageFetchError(`took longer than ${Math.round((deps.timeoutMs ?? IMAGE_FETCH_TIMEOUT_MS) / 1000)} s to download. Send the image as base64 instead.`);
        throw new ImageFetchError("download was interrupted. Try again or send the image as base64.");
      }
      const out = new Uint8Array(total);
      let o = 0;
      for (const c of chunks) {
        out.set(c, o);
        o += c.length;
      }
      return out;
    }
  } finally {
    clearTimeout(timer);
  }
}
