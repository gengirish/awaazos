import { readFileSync } from "node:fs";
import path from "node:path";
import { crc32 } from "node:zlib";

import { describe, expect, it, vi } from "vitest";

import { IMAGE_MAX_BYTES, MAX_IMAGES_PER_CALL } from "@/lib/store-builder/constants";
import { StoreBuilderError } from "@/lib/store-builder/errors";
import {
  checkImageUrl,
  fetchImageUrl,
  isBlockedAddress,
  safeLookup,
  type HttpGetFn,
  type HttpResponseLike,
  type ResolveFn,
} from "@/lib/store-builder/image-fetch";
import {
  detectImageType,
  jpegMarkers,
  pngChunks,
  stripImageMetadata,
  stripJpeg,
  webpChunks,
} from "@/lib/store-builder/image-strip";
import { decodeBase64Image, ingestImages } from "@/lib/store-builder/image";

const IMAGES = path.resolve(__dirname, "../../tests/store-builder/images");
const read = (f: string) => new Uint8Array(readFileSync(path.join(IMAGES, f)));

const bytes = (...parts: (number[] | string | Uint8Array)[]) => {
  const arrs = parts.map((p) => (typeof p === "string" ? new Uint8Array(Buffer.from(p, "latin1")) : p instanceof Uint8Array ? p : new Uint8Array(p)));
  return new Uint8Array(Buffer.concat(arrs));
};
const has = (hay: Uint8Array, needle: string) => Buffer.from(hay).includes(Buffer.from(needle, "latin1"));

function seg(marker: number, payload: Uint8Array | string): Uint8Array {
  const p = typeof payload === "string" ? new Uint8Array(Buffer.from(payload, "latin1")) : payload;
  const len = p.length + 2;
  return bytes([0xff, marker, len >> 8, len & 0xff], p);
}

/** A structurally valid tiny JPEG with every kind of metadata segment. */
function craftedJpeg(): Uint8Array {
  return bytes(
    [0xff, 0xd8],
    seg(0xe0, "JFIF\0\x01\x01\0\0\x01\0\x01\0\0"),
    seg(0xe1, "Exif\0\0MM\0*GPS 12.9716N 77.5946E OwnerName=Test Phone"),
    seg(0xe1, "http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>creator</x:xmpmeta>"),
    seg(0xe2, "ICC_PROFILE\0\x01\x01fakeprofile"),
    seg(0xe2, "MPF\0secondary-image-index"),
    seg(0xed, "Photoshop 3.0\0IPTC caption"),
    seg(0xee, "Adobe\0\x64\0\0\0\0\x01"),
    seg(0xfe, "a comment with a name"),
    seg(0xdb, new Uint8Array(65)),
    seg(0xc0, new Uint8Array([8, 0, 8, 0, 16, 1, 1, 0x11, 0])),
    seg(0xc4, new Uint8Array(20)),
    seg(0xda, new Uint8Array([1, 1, 0, 0, 0x3f, 0])),
    [0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78, 0x9a],
    seg(0xe1, "Exif\0\0between-scans"),
    seg(0xda, new Uint8Array([1, 1, 0, 0, 0x3f, 0])),
    [0xab, 0xcd],
    [0xff, 0xd9],
    "TRAILING Exif\0\0 secondary jpeg with GPS",
  );
}

function pngChunk(type: string, data: Uint8Array | string): Uint8Array {
  const d = typeof data === "string" ? new Uint8Array(Buffer.from(data, "latin1")) : data;
  const len = Buffer.alloc(4);
  len.writeUInt32BE(d.length);
  const td = bytes(type, d);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return bytes(len, td, crc);
}

function insertAfterIhdr(png: Uint8Array, ...chunks: Uint8Array[]): Uint8Array {
  const ihdrEnd = 8 + 12 + 13;
  return bytes(png.subarray(0, ihdrEnd), ...chunks, png.subarray(ihdrEnd));
}

function webpChunk(type: string, data: Uint8Array | string): Uint8Array {
  const d = typeof data === "string" ? new Uint8Array(Buffer.from(data, "latin1")) : data;
  const h = Buffer.alloc(8);
  h.write(type, 0, "latin1");
  h.writeUInt32LE(d.length, 4);
  return bytes(h, d, d.length & 1 ? [0] : []);
}

function craftedWebp(): Uint8Array {
  const vp8x = new Uint8Array(10);
  vp8x[0] = 0x20 | 0x10 | 0x08 | 0x04; // ICC, alpha, EXIF, XMP
  // canvas 640x480 → stored minus one, 24-bit LE
  vp8x[4] = 639 & 0xff;
  vp8x[5] = 639 >> 8;
  vp8x[7] = 479 & 0xff;
  vp8x[8] = 479 >> 8;
  const vp8l = new Uint8Array([0x2f, 0, 0, 0, 0, 1, 2, 3]);
  const body = bytes(
    "WEBP",
    webpChunk("VP8X", vp8x),
    webpChunk("ICCP", "icc-profile"),
    webpChunk("VP8L", vp8l),
    webpChunk("EXIF", "MM\0*GPS 12.97N 77.59E"),
    webpChunk("XMP ", "<x:xmpmeta>creator name</x:xmpmeta>"),
  );
  const head = Buffer.alloc(8);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(body.length, 4);
  return bytes(head, body);
}

// ─── Type detection ─────────────────────────────────────────────────

describe("detectImageType (magic bytes only)", () => {
  it("recognises the rendered JPEG and PNG fixtures", () => {
    expect(detectImageType(read("02-menu-photo.jpg"))).toBe("image/jpeg");
    expect(detectImageType(read("01-profile-screenshot.png"))).toBe("image/png");
  });
  it("recognises WebP", () => {
    expect(detectImageType(craftedWebp())).toBe("image/webp");
  });
  it("refuses GIF, HTML, PDF and SVG", () => {
    expect(detectImageType(bytes("GIF89a\x01\0\x01\0"))).toBeNull();
    expect(detectImageType(bytes("<!doctype html><html>"))).toBeNull();
    expect(detectImageType(bytes("%PDF-1.7"))).toBeNull();
    expect(detectImageType(bytes("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(detectImageType(bytes("RIFF\0\0\0\0WAVE"))).toBeNull();
  });
});

// ─── JPEG ───────────────────────────────────────────────────────────

describe("JPEG stripping", () => {
  it("drops APP1–APP15 (except ICC/Adobe), COM, MPF and trailing data; keeps image segments", () => {
    const input = craftedJpeg();
    const { bytes: out, width, height } = stripJpeg(input);
    expect(jpegMarkers(input)).toContain("APP1");
    expect(jpegMarkers(out)).toEqual(["SOI", "APP0", "APP2", "APP14", "DQT", "SOF", "DHT", "SOS", "SOS", "EOI"]);
    for (const s of ["Exif", "GPS", "xmpmeta", "MPF", "Photoshop", "comment", "TRAILING", "between-scans"]) expect(has(out, s)).toBe(false);
    expect(has(out, "ICC_PROFILE")).toBe(true);
    expect(has(out, "Adobe")).toBe(true);
    expect(width).toBe(16);
    expect(height).toBe(8);
    expect([...out.subarray(-2)]).toEqual([0xff, 0xd9]);
    // entropy-coded data, stuffed bytes and restart markers survive byte for byte
    expect(Buffer.from(out).includes(Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78, 0x9a]))).toBe(true);
  });

  it("a real JPEG with an injected EXIF APP1 strips back to the original bytes", () => {
    const orig = read("02-menu-photo.jpg");
    const withExif = bytes(orig.subarray(0, 2), seg(0xe1, "Exif\0\0MM\0*GPS 12.9716N 77.5946E Make=FakePhone"), orig.subarray(2));
    expect(has(withExif, "GPS")).toBe(true);
    const stripped = stripImageMetadata(withExif, "image/jpeg");
    expect(has(stripped.bytes, "Exif")).toBe(false);
    expect(Buffer.from(stripped.bytes).equals(Buffer.from(stripImageMetadata(orig, "image/jpeg").bytes))).toBe(true);
    // the fixture itself had nothing to strip: unchanged
    expect(Buffer.from(stripImageMetadata(orig, "image/jpeg").bytes).equals(Buffer.from(orig))).toBe(true);
    expect(stripped.width).toBeGreaterThan(100);
    expect(stripped.height).toBeGreaterThan(100);
  });

  it("rejects a truncated header", () => {
    expect(() => stripJpeg(bytes([0xff, 0xd8, 0xff, 0xe1, 0x40, 0x00, 1, 2]))).toThrow(/length/);
  });
});

// ─── PNG ────────────────────────────────────────────────────────────

describe("PNG stripping", () => {
  it("drops eXIf, tEXt, zTXt, iTXt, tIME and trailing bytes; the rest is unchanged", () => {
    const orig = read("01-profile-screenshot.png");
    const dirty = bytes(
      insertAfterIhdr(
        orig,
        pngChunk("tEXt", "Author\0Some Person"),
        pngChunk("eXIf", "MM\0*GPS"),
        pngChunk("zTXt", "Comment\0\0xx"),
        pngChunk("iTXt", "Location\0\0\0\0\x0012.97N"),
        pngChunk("tIME", new Uint8Array(7)),
        pngChunk("sRGB", new Uint8Array([0])),
      ),
      "trailing-junk",
    );
    const out = stripImageMetadata(dirty, "image/png");
    const types = pngChunks(out.bytes).map((c) => c.type);
    expect(types).not.toEqual(expect.arrayContaining(["tEXt"]));
    for (const t of ["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]) expect(types).not.toContain(t);
    expect(types[0]).toBe("IHDR");
    expect(types).toContain("sRGB");
    expect(types).toContain("IDAT");
    expect(types[types.length - 1]).toBe("IEND");
    expect(has(out.bytes, "trailing-junk")).toBe(false);
    expect(out.width).toBe(new DataView(orig.buffer, orig.byteOffset).getUint32(16));
    // Removing the injected chunks (keeping sRGB) gives back the original + sRGB only
    const expected = insertAfterIhdr(orig, pngChunk("sRGB", new Uint8Array([0])));
    expect(Buffer.from(out.bytes).equals(Buffer.from(expected))).toBe(true);
  });
});

// ─── WebP ───────────────────────────────────────────────────────────

describe("WebP stripping", () => {
  it("drops EXIF and XMP chunks, clears their VP8X flags and fixes the RIFF size", () => {
    const input = craftedWebp();
    const out = stripImageMetadata(input, "image/webp");
    const chunks = webpChunks(out.bytes);
    expect(chunks.map((c) => c.type)).toEqual(["VP8X", "ICCP", "VP8L"]);
    const flags = out.bytes[12 + 8]!;
    expect(flags & 0x08).toBe(0);
    expect(flags & 0x04).toBe(0);
    expect(flags & 0x20).toBe(0x20); // ICC kept
    expect(flags & 0x10).toBe(0x10); // alpha kept
    const riff = new DataView(out.bytes.buffer, out.bytes.byteOffset).getUint32(4, true);
    expect(riff).toBe(out.bytes.length - 8);
    expect(has(out.bytes, "GPS")).toBe(false);
    expect(has(out.bytes, "xmpmeta")).toBe(false);
    expect(out.width).toBe(640);
    expect(out.height).toBe(480);
  });
});

// ─── ingestImages: limits, base64, mime ─────────────────────────────

async function rejection(p: Promise<unknown>): Promise<StoreBuilderError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(StoreBuilderError);
    return e as StoreBuilderError;
  }
  throw new Error("expected a rejection");
}

describe("ingestImages", () => {
  const png = read("01-profile-screenshot.png");

  it("accepts base64 with and without a data: URL prefix and strips metadata", async () => {
    const dirty = insertAfterIhdr(png, pngChunk("tEXt", "Author\0Some Person"));
    const b64 = Buffer.from(dirty).toString("base64");
    const [a, b] = await ingestImages([
      { kind: "base64", data: b64 },
      { kind: "base64", data: `data:image/png;base64,${b64}` },
    ]);
    expect(a!.mime).toBe("image/png");
    expect(a!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(a!.sha256).toBe(b!.sha256);
    expect(has(a!.bytes, "Some Person")).toBe(false);
    expect(a!.width).toBeGreaterThan(0);
  });

  it("types by magic bytes and ignores a wrong declared mime", async () => {
    const [img] = await ingestImages([{ kind: "bytes", bytes: png, mimeType: "image/jpeg" }]);
    expect(img!.mime).toBe("image/png");
  });

  it("rejects non-images with the index and the fix", async () => {
    const e = await rejection(
      ingestImages([
        { kind: "bytes", bytes: png },
        { kind: "bytes", bytes: bytes("<html><body>login</body></html>"), mimeType: "image/png" },
      ]),
    );
    expect(e.code).toBe("image_rejected");
    expect(e.status).toBe(400);
    expect(e.message).toMatch(/^images\[1\]: .*JPEG, PNG or WebP/);
    expect(e.details).toEqual({ index: 1 });
  });

  it(`rejects more than ${MAX_IMAGES_PER_CALL} images`, async () => {
    const e = await rejection(ingestImages(Array.from({ length: MAX_IMAGES_PER_CALL + 1 }, () => ({ kind: "bytes" as const, bytes: png }))));
    expect(e.message).toMatch(/at most 6/);
  });

  it("rejects oversize base64 before decoding it", async () => {
    const spy = vi.spyOn(Buffer, "from");
    const big = "A".repeat(Math.ceil((IMAGE_MAX_BYTES * 4) / 3) + 1000);
    expect(() => decodeBase64Image(big, 2)).toThrow(/images\[2\]: is larger than 4 MB/);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("rejects oversize bytes", async () => {
    const big = new Uint8Array(IMAGE_MAX_BYTES + 1);
    big.set(png.subarray(0, 8));
    const e = await rejection(ingestImages([{ kind: "bytes", bytes: big }]));
    expect(e.message).toMatch(/larger than 4 MB/);
  });

  it("rejects invalid base64 and empty input", async () => {
    expect((await rejection(ingestImages([{ kind: "base64", data: "not base64 at all!!" }]))).message).toMatch(/not valid base64/);
    expect((await rejection(ingestImages([{ kind: "base64", data: "" }]))).message).toMatch(/empty/);
  });

  it("rejects a damaged image of a known type", async () => {
    const e = await rejection(ingestImages([{ kind: "bytes", bytes: png.subarray(0, 40) }]));
    expect(e.message).toMatch(/damaged or truncated/);
  });

  it("fetches a URL through the SSRF guard (fakes) and strips the result", async () => {
    const jpeg = craftedJpeg();
    const [img] = await ingestImages([{ kind: "url", url: "https://cdn.example.com/menu.jpg" }], {
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      httpGet: async () => okResponse(jpeg, "image/jpeg"),
    });
    expect(img!.mime).toBe("image/jpeg");
    expect(has(img!.bytes, "Exif")).toBe(false);
  });

  it("names the index when a URL is refused", async () => {
    const e = await rejection(ingestImages([{ kind: "url", url: "http://example.com/a.jpg" }]));
    expect(e.message).toMatch(/^images\[0\]: the link must be an https/);
  });
});

// ─── SSRF guard ─────────────────────────────────────────────────────

function okResponse(body: Uint8Array, type: string, extra: Record<string, string> = {}): HttpResponseLike {
  return {
    status: 200,
    headers: { "content-type": type, ...extra },
    body: (async function* () {
      yield body;
    })(),
    abort: () => {},
  };
}

describe("isBlockedAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "fe80::1",
    "fc00::1",
    "fd00:ec2::254",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:a9fe:a9fe",
    "64:ff9b::a00:1",
    "2002:0a00:0001::1",
    "ff02::1",
    "not-an-ip",
  ])("blocks %s", (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });
  it.each(["93.184.216.34", "8.8.8.8", "2606:4700:4700::1111", "::ffff:8.8.8.8", "172.32.0.1"])("allows %s", (ip) => {
    expect(isBlockedAddress(ip)).toBe(false);
  });
});

describe("checkImageUrl", () => {
  it.each([
    ["http://example.com/a.jpg", /https/],
    ["https://user:pw@example.com/a.jpg", /username or password/],
    ["https://example.com:8443/a.jpg", /standard https port/],
    ["https://localhost/a.jpg", /private or internal/],
    ["https://metadata.google.internal/a", /private or internal/],
    ["https://intranet/a.jpg", /private or internal/],
    ["https://127.0.0.1/a.jpg", /private or internal/],
    ["https://169.254.169.254/latest/meta-data", /private or internal/],
    ["https://[::1]/a.jpg", /private or internal/],
    ["https://[::ffff:10.0.0.1]/a.jpg", /private or internal/],
    ["https://www.instagram.com/sugarloaf.homebakes/", /social-media page/],
    ["https://instagram.com/p/abc", /social-media page/],
    ["https://wa.me/919999901234", /social-media page/],
    ["not a url", /not a valid URL/],
  ])("refuses %s", (url, msg) => {
    expect(() => checkImageUrl(url)).toThrow(msg);
  });
  it("allows a public CDN image URL (including Instagram's CDN)", () => {
    expect(checkImageUrl("https://scontent.cdninstagram.com/v/t51/abc.jpg").hostname).toBe("scontent.cdninstagram.com");
  });
});

describe("fetchImageUrl", () => {
  const jpeg = craftedJpeg();
  const publicDns: ResolveFn = async () => [{ address: "93.184.216.34", family: 4 }];

  it("refuses a host that resolves to a private address without making a request", async () => {
    const httpGet = vi.fn<HttpGetFn>();
    await expect(
      fetchImageUrl("https://evil.example.com/a.jpg", { resolve: async () => [{ address: "10.0.0.5", family: 4 }], httpGet }),
    ).rejects.toThrow(/private or internal address/);
    expect(httpGet).not.toHaveBeenCalled();
  });

  it("refuses when any of several addresses is private", async () => {
    const httpGet = vi.fn<HttpGetFn>();
    await expect(
      fetchImageUrl("https://mixed.example.com/a.jpg", {
        resolve: async () => [
          { address: "93.184.216.34", family: 4 },
          { address: "::1", family: 6 },
        ],
        httpGet,
      }),
    ).rejects.toThrow(/private/);
    expect(httpGet).not.toHaveBeenCalled();
  });

  it("re-checks every redirect hop and refuses a redirect to a private address", async () => {
    const httpGet = vi.fn<HttpGetFn>(async (url) => {
      if (url.hostname === "cdn.example.com") return { status: 302, headers: { location: "https://169.254.169.254/latest/meta-data" }, body: (async function* () {})(), abort: () => {} };
      return okResponse(jpeg, "image/jpeg");
    });
    await expect(fetchImageUrl("https://cdn.example.com/a.jpg", { resolve: publicDns, httpGet })).rejects.toThrow(/private or internal/);
    expect(httpGet).toHaveBeenCalledTimes(1);
  });

  it("refuses a redirect to a host whose DNS is private", async () => {
    const resolve: ResolveFn = async (host) => (host === "internal.example.com" ? [{ address: "192.168.0.10", family: 4 }] : [{ address: "93.184.216.34", family: 4 }]);
    const httpGet = vi.fn<HttpGetFn>(async () => ({ status: 301, headers: { location: "https://internal.example.com/x.jpg" }, body: (async function* () {})(), abort: () => {} }));
    await expect(fetchImageUrl("https://cdn.example.com/a.jpg", { resolve, httpGet })).rejects.toThrow(/private/);
    expect(httpGet).toHaveBeenCalledTimes(1);
  });

  it("follows at most 3 redirects", async () => {
    let n = 0;
    const httpGet = vi.fn<HttpGetFn>(async () => ({ status: 302, headers: { location: `/next${++n}.jpg` }, body: (async function* () {})(), abort: () => {} }));
    await expect(fetchImageUrl("https://cdn.example.com/a.jpg", { resolve: publicDns, httpGet })).rejects.toThrow(/more than 3 times/);
    expect(httpGet).toHaveBeenCalledTimes(4);
  });

  it("follows a relative redirect to the image", async () => {
    const httpGet = vi.fn<HttpGetFn>(async (url) =>
      url.pathname === "/a.jpg" ? { status: 302, headers: { location: "/real.jpg" }, body: (async function* () {})(), abort: () => {} } : okResponse(jpeg, "image/jpeg"),
    );
    const out = await fetchImageUrl("https://cdn.example.com/a.jpg", { resolve: publicDns, httpGet });
    expect(out.length).toBe(jpeg.length);
    expect(httpGet.mock.calls[1]![0].href).toBe("https://cdn.example.com/real.jpg");
  });

  it("refuses an HTML page before reading its body", async () => {
    const body = vi.fn();
    const httpGet: HttpGetFn = async () => ({
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: { [Symbol.asyncIterator]: body } as unknown as AsyncIterable<Uint8Array>,
      abort: () => {},
    });
    await expect(fetchImageUrl("https://example.com/page", { resolve: publicDns, httpGet })).rejects.toThrow(/web page/);
    expect(body).not.toHaveBeenCalled();
  });

  it("refuses a declared and a streamed oversize body", async () => {
    await expect(
      fetchImageUrl("https://cdn.example.com/a.jpg", { resolve: publicDns, httpGet: async () => okResponse(jpeg, "image/jpeg", { "content-length": String(IMAGE_MAX_BYTES + 1) }) }),
    ).rejects.toThrow(/larger than 4 MB/);
    const chunk = new Uint8Array(1024 * 1024);
    const abort = vi.fn();
    await expect(
      fetchImageUrl("https://cdn.example.com/a.jpg", {
        resolve: publicDns,
        httpGet: async () => ({
          status: 200,
          headers: { "content-type": "image/jpeg" },
          body: (async function* () {
            for (let i = 0; i < 10; i++) yield chunk;
          })(),
          abort,
        }),
      }),
    ).rejects.toThrow(/larger than 4 MB/);
    expect(abort).toHaveBeenCalled();
  });

  it("times out", async () => {
    const httpGet: HttpGetFn = (_u, _l, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
    await expect(fetchImageUrl("https://slow.example.com/a.jpg", { resolve: publicDns, httpGet, timeoutMs: 20 })).rejects.toThrow(/took longer/);
  });

  it("safeLookup refuses a rebinding answer at connect time", async () => {
    let calls = 0;
    const lookup = safeLookup(async () => (++calls === 1 ? [{ address: "93.184.216.34", family: 4 }] : [{ address: "127.0.0.1", family: 4 }]));
    const run = () =>
      new Promise<unknown>((resolve) => {
        (lookup as unknown as (h: string, o: object, cb: (e: unknown, a?: unknown) => void) => void)("rebind.example.com", {}, (e, a) => resolve(e ?? a));
      });
    expect(await run()).toBe("93.184.216.34");
    const second = (await run()) as NodeJS.ErrnoException;
    expect(second.code).toBe("EBLOCKED");
  });
});
