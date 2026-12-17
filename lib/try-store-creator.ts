/**
 * Who made a /try store (docs/TRY_STORE.md): the visitor whose `awz_try` cookie holds
 * a token whose SHA-256 is the store's `SelfServeDemo.creatorTokenHash`. The cookie is
 * httpOnly and only ever set by POST /api/try-store, so this reads it on the server.
 * Used by the store page (show "Keep this store" to its maker) and by the keep page
 * and route (`keepSelfServeDemoStore` in lib/demo-store.ts).
 */
import { cookies } from "next/headers";

import { creatorTokensFromCookie, TRY_COOKIE } from "@/lib/try-store";
import { hashCreatorToken } from "@/lib/try-store-server";

/** The hashes of the well-formed tokens in a cookie value (at most TRY_COOKIE_MAX_TOKENS). */
export function creatorTokenHashes(cookieValue: string | undefined | null): string[] {
  return creatorTokensFromCookie(cookieValue ?? undefined).map(hashCreatorToken);
}

/** This request's creator-token hashes. Empty when there is no cookie. */
export async function viewerCreatorHashes(): Promise<string[]> {
  return creatorTokenHashes((await cookies()).get(TRY_COOKIE)?.value);
}

/** Whether this request's visitor made the store whose stored hash is given. */
export async function viewerMadeTryStore(storedHash: string): Promise<boolean> {
  return (await viewerCreatorHashes()).includes(storedHash);
}
