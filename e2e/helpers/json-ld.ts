/**
 * The JSON-LD objects in a page's HTML (lib/json-ld.ts), and its canonical link, for specs that
 * check structured data against what the page shows.
 */
export type JsonLdObject = Record<string, unknown> & { "@type"?: string };

export function jsonLdBlocks(html: string): JsonLdObject[] {
  const out: JsonLdObject[] = [];
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    out.push(JSON.parse(m[1]!) as JsonLdObject);
  }
  return out;
}

export function jsonLdOfType(html: string, type: string): JsonLdObject {
  const found = jsonLdBlocks(html).find((b) => b["@type"] === type);
  if (!found) throw new Error(`no ${type} JSON-LD on the page`);
  return found;
}

export function canonicalHref(html: string): string | undefined {
  return html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
}
