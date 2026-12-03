import { jsonLdScript } from "@/lib/json-ld";

/**
 * A `<script type="application/ld+json">` (lib/json-ld.ts). The only `dangerouslySetInnerHTML` here
 * is `jsonLdScript`'s output: JSON with every `<` escaped, so no value can close the tag or add markup.
 */
export function JsonLd({ data }: { data: unknown }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(data) }} />;
}
