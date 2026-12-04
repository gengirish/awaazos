/**
 * OWNER: agent D (phase 6). Daily caps per key (or per user for the chat page), counted from the DB (fail closed).
 * STUB.
 */
import type { Caller } from "@/lib/store-builder/types";

export async function assertDraftQuota(_caller: Caller): Promise<void> {
  throw new Error("not implemented");
}
export async function assertStoreQuota(_caller: Caller): Promise<void> {
  throw new Error("not implemented");
}
