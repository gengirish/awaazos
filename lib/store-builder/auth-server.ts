/**
 * OWNER: agent D (phase 6). Bearer API key → Caller. Rate limited, revocation-aware.
 * STUB.
 */
import type { Caller } from "@/lib/store-builder/types";

/** Throws StoreBuilderError("unauthorized" | "rate_limited") — same message for missing, wrong and revoked keys. */
export async function authenticateBearer(_authorizationHeader: string | null): Promise<Caller> {
  throw new Error("not implemented");
}
